#!/usr/bin/env node
// pilot.mjs — answers the pilot's measurable gates. `npm run pilot`
//
//   node pilot.mjs           full report
//   node pilot.mjs edits     edit rate only
//   node pilot.mjs tokens    token spend only
//
// Two of the pilot gates cannot be reconstructed after the fact, so this has
// to exist before the first onboarding, not after:
//
//   "teachers materially edit under 30% of generated plans"
//        needs the AI's draft recorded before the teacher touched it. The
//        vault's git history is that record, but only if the ingest commits
//        its own output first — see the draft-commit convention below.
//
//   "onboarding token spend under $100 per teacher"
//        needs per-teacher accounting. Two sources: Claude Code transcripts
//        (the ingest, which is most of the spend) and pilot-usage.jsonl
//        (the site engine's reframe calls).
//
// Everything here is read-only. It reports; it never edits a vault.

import { readFile, readdir, access } from "node:fs/promises"
import { join, sep } from "node:path"
import { homedir } from "node:os"
import { execFileSync } from "node:child_process"
import { loadConfig } from "./config.mjs"
import { isPrivateNote } from "./filter.mjs"
import { isMain, vaultRootOf } from "./paths.mjs"

const HERE = import.meta.dirname
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

// ── The draft-commit convention ─────────────────────────────────────────────
// After an ingest writes pages, the agent commits immediately with this
// trailer. That commit is the AI's unedited draft; everything the teacher
// changes afterwards lands in later commits, so the diff between the two is
// the edit rate. Without the trailer there is no draft to compare against and
// this tool says so loudly rather than reporting a flattering 0%.
const DRAFT_TRAILER = "Pilot-Draft: true"

// ── Pricing (dollars per million tokens, cached 2026-12-10) ─────────────────
// Update when Anthropic's pricing page changes. `read` is the cache-read rate,
// listed per model because it is no longer a fixed share of the input price.
// Cache writes are: 1.25x input for the 5-minute kind, 2x for the 1-hour kind.
// A model missing from this table is never guessed at: the report names it and
// declines to give a verdict.
const PRICES = {
  "claude-fable-5-2": { in: 8, out: 40, read: 0.2 },
  "claude-mythos-5-2": { in: 8, out: 40, read: 0.2 },
  "claude-fable-5-1": { in: 10, out: 50, read: 0.25 },
  "claude-mythos-5-1": { in: 10, out: 50, read: 0.25 },
  "claude-fable-5": { in: 10, out: 50, read: 1 },
  "claude-mythos-5": { in: 10, out: 50, read: 1 },
  "claude-opus-5-6": { in: 4, out: 20, read: 0.2 },
  "claude-opus-5-5": { in: 4, out: 20, read: 0.2 },
  "claude-opus-5": { in: 5, out: 25, read: 0.5 },
  "claude-opus-4-8": { in: 5, out: 25, read: 0.5 },
  "claude-opus-4-7": { in: 5, out: 25, read: 0.5 },
  "claude-opus-4-6": { in: 5, out: 25, read: 0.5 },
  "claude-sonnet-5-6": { in: 2, out: 10, read: 0.1 },
  "claude-sonnet-5-5": { in: 2, out: 10, read: 0.1 },
  "claude-sonnet-5": { in: 2, out: 10, read: 0.2 },
  "claude-sonnet-4-6": { in: 3, out: 15, read: 0.3 },
  // Two rate cards, chosen by the length of each prompt.
  "claude-haiku-5-5": {
    in: 0.1,
    out: 0.5,
    read: 0.01,
    long: { over: 100_000, in: 0.5, out: 2.5, read: 0.05 },
  },
  "claude-haiku-4-5": { in: 1, out: 5, read: 0.1 },
}
// Dated snapshots and Claude Code's "[1m]" context suffix bill as the base model.
const priceOf = (model) => PRICES[model?.replace(/\[1m\]$/, "").replace(/-\d{8}$/, "")] ?? null

// The price of ONE request. Not of a sum of them: the long-prompt rate depends
// on each request's own size.
export function cost(model, u) {
  let p = priceOf(model)
  if (!p) return null
  if (p.long && u.input + u.cacheRead + u.cacheWrite > p.long.over) p = p.long
  const write1h = u.cacheWrite1h ?? 0
  const dollars =
    u.input * p.in +
    (u.cacheWrite - write1h) * p.in * 1.25 +
    write1h * p.in * 2 +
    u.cacheRead * p.read +
    u.output * p.out
  return (dollars * (u.fast ? 2 : 1)) / 1_000_000 // fast mode bills double
}

// The gate asks whether spend stayed UNDER a limit, so anything missing from
// the total can only make a pass wrong. A failure stands on partial data.
export function spendVerdict({ total, ingestFound, unpriced }) {
  if (total >= 100) return "✗ over $100"
  if (!ingestFound) return "✗ NOT MEASURABLE — the ingest, usually most of the spend, was not found"
  if (unpriced) return "✗ NOT MEASURABLE — some usage has no price, so the real total is higher"
  return "✓ under $100"
}

const money = (n) => `$${n.toFixed(2)}`
const pct = (n, d) => (d === 0 ? "n/a" : `${Math.round((n / d) * 100)}%`)

// ── Edit rate ───────────────────────────────────────────────────────────────

const git = (vaultRoot, args) =>
  execFileSync("git", args, { cwd: vaultRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })

// A page counts as materially edited when the teacher changed real content,
// not just approved it. Frontmatter workflow keys are excluded by definition:
// adding `publish: public` IS the approval, and `last_updated` moves with it.
export function normalize(text) {
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/)
  const body = fm ? text.slice(fm[0].length) : text
  const keptFm = (fm?.[1] ?? "")
    .split("\n")
    .filter((l) => !/^(publish|last_updated|modified):/.test(l))
    .join("\n")
  return (keptFm + "\n" + body)
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l !== "")
}

export function changedLines(before, after) {
  // Line-set difference in both directions: enough to size an edit without
  // pulling in a diff library, and symmetric so additions and deletions count.
  const a = new Map()
  for (const l of before) a.set(l, (a.get(l) ?? 0) + 1)
  let added = 0
  for (const l of after) {
    const n = a.get(l) ?? 0
    if (n > 0) a.set(l, n - 1)
    else added++
  }
  const removed = [...a.values()].reduce((s, n) => s + n, 0)
  return added + removed
}

async function editRate(vaultRoot, vaultWiki) {
  const log = git(vaultRoot, ["log", "--format=%H%x00%s%x00%b%x1e"]).split("\x1e")
  const drafts = []
  for (const entry of log) {
    const [hash, subject, body] = entry.replace(/^\n/, "").split("\x00")
    if (hash && body?.includes(DRAFT_TRAILER)) drafts.push({ hash, subject })
  }
  if (!drafts.length) {
    return {
      ok: false,
      why:
        `no commit carries the "${DRAFT_TRAILER}" trailer, so there is no record of what the AI\n` +
        `      drafted before the teacher edited it. The edit-rate gate cannot be measured for\n` +
        `      this vault. Fix it before the next ingest: the agent must commit its own output\n` +
        `      immediately, with that trailer, and the teacher edits in later commits.`,
    }
  }

  // Walk drafts oldest-first so a page's FIRST draft is the baseline.
  const baseline = new Map()
  for (const { hash } of drafts.reverse()) {
    const files = git(vaultRoot, ["show", "--name-only", "--format=", hash]).trim().split("\n")
    for (const f of files) {
      if (!f.endsWith(".md") || baseline.has(f)) continue
      try {
        baseline.set(f, git(vaultRoot, ["show", `${hash}:${f}`]))
      } catch {
        /* file added then deleted; nothing to compare */
      }
    }
  }

  const rel = (f) => f.replace(/^wiki\//, "")
  const pages = []
  for (const [file, draft] of baseline) {
    // Only course plans count toward the gate — the index, log, and calendar
    // are bookkeeping the teacher is expected to touch.
    if (isPrivateNote(file)) continue // notes and answers, not plans
    if (!/\/(lesson-plans|unit-plans|assessments)\//.test(file) && !/\/classes\//.test(file))
      continue
    let current
    try {
      current = await readFile(join(vaultRoot, file), "utf8")
    } catch {
      pages.push({ rel: rel(file), deleted: true, changed: 0, total: 0 })
      continue
    }
    const b = normalize(draft)
    const a = normalize(current)
    pages.push({ rel: rel(file), changed: changedLines(b, a), total: b.length })
  }

  // "Materially edited" = more than two content lines changed. One or two is a
  // typo fix or a date correction; the gate is about plans a teacher had to
  // rewrite, not plans they proofread.
  const MATERIAL = 2
  const edited = pages.filter((p) => p.changed > MATERIAL)
  return { ok: true, drafts: drafts.length, pages, edited, vaultWiki }
}

// ── Token spend ─────────────────────────────────────────────────────────────

// Claude Code stores one transcript per session under a directory named after
// the project path, with everything but letters and digits flattened to a dash.
// Getting this wrong silently reports zero ingest spend, which reads as "cheap"
// rather than "not found".
const projectDirFor = (p) => join(homedir(), ".claude", "projects", p.replace(/[^a-zA-Z0-9]/g, "-"))

// The billed requests in one transcript. A reply is written as one line per
// block of content, each repeating the usage of the whole request, so lines are
// not requests: adding them up counts a long reply several times over.
export function billedRequests(transcript) {
  const requests = new Map()
  let unnamed = 0
  for (const line of transcript.split("\n")) {
    if (!line.trim()) continue
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    const u = e?.message?.usage
    const model = e?.message?.model ?? "unknown"
    // Claude Code tags locally-generated messages "<synthetic>"; they carry
    // a usage block but were never billed.
    if (!u || model === "<synthetic>") continue
    requests.set(e.message.id ?? `unnamed ${unnamed++}`, {
      model,
      ts: e.timestamp ?? "",
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      cacheWrite1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
      fast: u.speed === "fast",
    })
  }
  return requests
}

// Total a list of requests, setting aside the models that have no price.
function priced(requests, unknown) {
  let sum = 0
  for (const r of requests) {
    const c = cost(r.model, r)
    if (c === null) unknown.add(r.model)
    else sum += c
  }
  return sum
}

async function ingestSpend(vaultRoot, unknown) {
  const dir = projectDirFor(vaultRoot)
  if (!(await exists(dir))) return { dir, sessions: [] }
  const sessions = []
  // Recursive, because the helpers a session starts keep their own transcripts
  // in a folder beneath it. A resumed session can copy earlier history, so a
  // request already counted in one file is skipped in the next.
  const counted = new Set()
  for (const name of (await readdir(dir, { recursive: true })).sort()) {
    if (!name.endsWith(".jsonl")) continue
    const requests = billedRequests(await readFile(join(dir, name), "utf8"))
    const fresh = [...requests].filter(([id]) => id.startsWith("unnamed ") || !counted.has(id))
    for (const [id] of fresh) counted.add(id)
    if (!fresh.length) continue
    const id = name.split(sep)[0].replace(/\.jsonl$/, "")
    let session = sessions.find((s) => s.id === id)
    if (!session) sessions.push((session = { id, cost: 0, lastTs: "" }))
    session.cost += priced(
      fresh.map(([, r]) => r),
      unknown,
    )
    for (const [, r] of fresh) if (r.ts > session.lastTs) session.lastTs = r.ts
  }
  sessions.sort((a, b) => a.lastTs.localeCompare(b.lastTs))
  return { dir, sessions }
}

async function reframeSpend(unknown) {
  const path = join(HERE, "pilot-usage.jsonl")
  if (!(await exists(path))) return { found: false }
  const requests = []
  for (const line of (await readFile(path, "utf8")).split("\n")) {
    if (!line.trim()) continue
    try {
      requests.push({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...JSON.parse(line) })
    } catch {
      /* a line cut short by a crash */
    }
  }
  return { found: true, calls: requests.length, cost: priced(requests, unknown) }
}

// ── Report ──────────────────────────────────────────────────────────────────

// Importing this module (for tests) must not run the report.
if (!isMain(import.meta.url)) {
  // imported — export only
} else {
  const cfg = await loadConfig()
  const vaultRoot = vaultRootOf(cfg.vault)
  const which = process.argv[2] ?? "all"

  console.log("")
  console.log(`Pilot metrics — ${cfg.site.title}`)
  console.log(`  vault: ${vaultRoot}`)

  if (which === "all" || which === "edits") {
    console.log("")
    console.log("── Edit rate ─────────────────────────────────────────────")
    let r
    try {
      r = await editRate(vaultRoot, cfg.vault)
    } catch (err) {
      r = {
        ok: false,
        why: `could not read the vault's git history (${err.message.split("\n")[0]})`,
      }
    }
    if (!r.ok) {
      console.log(`  ✗ NOT MEASURABLE: ${r.why}`)
    } else if (!r.pages.length) {
      console.log(`  ${r.drafts} draft commit(s) found, but no course plans in them yet.`)
    } else {
      const rate = pct(r.edited.length, r.pages.length)
      const gate = r.edited.length / r.pages.length < 0.3 ? "✓ under 30%" : "✗ over 30%"
      console.log(
        `  ${r.edited.length} of ${r.pages.length} plans materially edited — ${rate}  ${gate}`,
      )
      console.log(`  (from ${r.drafts} draft commit(s); a plan counts as edited when the teacher`)
      console.log(`   changed more than two content lines, ignoring the publish approval itself)`)
      console.log("")
      for (const p of r.pages.sort((a, b) => b.changed - a.changed).slice(0, 12)) {
        const mark = p.deleted ? "deleted" : p.changed > 2 ? "edited " : "kept   "
        console.log(`    ${mark}  ${String(p.changed).padStart(4)} line(s)  ${p.rel}`)
      }
      if (r.pages.length > 12) console.log(`    … and ${r.pages.length - 12} more`)
    }
  }

  if (which === "all" || which === "tokens") {
    console.log("")
    console.log("── Token spend ───────────────────────────────────────────")
    const unknown = new Set()

    const ing = await ingestSpend(vaultRoot, unknown)
    const ingest = ing.sessions.reduce((t, s) => t + s.cost, 0)
    if (!ing.sessions.length) {
      console.log(`  ingest:  no Claude Code transcripts found for this vault`)
      console.log(`           (looked in ${ing.dir.replace(homedir(), "~")})`)
    } else {
      console.log(
        `  ingest:  ${money(ingest)}  across ${ing.sessions.length} Claude Code session(s)`,
      )
      for (const s of ing.sessions.slice(-5))
        console.log(`             ${money(s.cost)}  ${s.lastTs.slice(0, 10)}  ${s.id.slice(0, 8)}`)
      if (ing.sessions.length > 5) console.log(`             … and ${ing.sessions.length - 5} more`)
    }

    const ref = await reframeSpend(unknown)
    if (!ref.found) {
      console.log(`  publish: nothing recorded yet (pilot-usage.jsonl appears on the first sync)`)
    } else {
      console.log(`  publish: ${money(ref.cost)}  across ${ref.calls} model call(s)`)
    }

    const total = ingest + (ref.cost ?? 0)
    const verdict = spendVerdict({
      total,
      ingestFound: ing.sessions.length > 0,
      unpriced: unknown.size > 0,
    })
    console.log("")
    console.log(`  TOTAL:   ${money(total)}   ${verdict}`)
    if (unknown.size) {
      console.log("")
      console.log(`  ⚠ no price for: ${[...unknown].join(", ")} (left out of the total)`)
      console.log(`    Add the missing prices to PRICES in pilot.mjs.`)
    }
    console.log("")
    console.log(`  Prices cached 2026-12-10, at Anthropic's own API rates.`)
    console.log(`  Treat as an estimate for the gate, not as billing.`)
  }

  console.log("")
}
