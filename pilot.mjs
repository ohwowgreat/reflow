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
import { join, basename } from "node:path"
import { homedir } from "node:os"
import { execFileSync } from "node:child_process"
import { loadConfig } from "./config.mjs"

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

// ── Pricing (per million tokens, cached 2026-06-24) ─────────────────────────
// Update when Anthropic's pricing page changes. Cache reads bill at ~0.1x
// input; 5-minute cache writes at 1.25x. Unknown models price at zero and are
// listed in the report rather than silently guessed at.
const PRICES = {
  "claude-fable-5": { in: 10, out: 50 },
  "claude-opus-5": { in: 5, out: 25 },
  "claude-opus-4-8": { in: 5, out: 25 },
  "claude-opus-4-7": { in: 5, out: 25 },
  "claude-opus-4-6": { in: 5, out: 25 },
  "claude-sonnet-5": { in: 3, out: 15 },
  "claude-sonnet-4-6": { in: 3, out: 15 },
  "claude-haiku-4-5": { in: 1, out: 5 },
}
const priceOf = (model) => PRICES[model] ?? PRICES[model?.replace(/-\d{8}$/, "")] ?? null

export function cost(model, u) {
  const p = priceOf(model)
  if (!p) return null
  return (
    (u.input * p.in + u.cacheWrite * p.in * 1.25 + u.cacheRead * p.in * 0.1 + u.output * p.out) /
    1_000_000
  )
}

const money = (n) => (n === null ? "  n/a  " : `$${n.toFixed(2)}`)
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
// the project path, with every separator flattened to a dash: slashes, dots,
// spaces, and underscores alike. Getting this wrong silently reports zero
// ingest spend, which reads as "cheap" rather than "not found".
const projectDirFor = (p) => join(homedir(), ".claude", "projects", p.replace(/[/._ ]/g, "-"))

async function ingestSpend(vaultRoot) {
  const dir = projectDirFor(vaultRoot)
  if (!(await exists(dir))) return { found: false, dir }
  const sessions = []
  for (const name of await readdir(dir)) {
    if (!name.endsWith(".jsonl")) continue
    const byModel = new Map()
    let firstTs, lastTs
    for (const line of (await readFile(join(dir, name), "utf8")).split("\n")) {
      if (!line.trim()) continue
      let e
      try {
        e = JSON.parse(line)
      } catch {
        continue
      }
      if (e.timestamp) {
        firstTs ??= e.timestamp
        lastTs = e.timestamp
      }
      const u = e.message?.usage
      if (!u) continue
      const model = e.message?.model ?? "unknown"
      // Claude Code tags locally-generated messages "<synthetic>"; they carry
      // a usage block but were never billed.
      if (model === "<synthetic>") continue
      const acc = byModel.get(model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      acc.input += u.input_tokens ?? 0
      acc.output += u.output_tokens ?? 0
      acc.cacheRead += u.cache_read_input_tokens ?? 0
      acc.cacheWrite += u.cache_creation_input_tokens ?? 0
      byModel.set(model, acc)
    }
    if (byModel.size) sessions.push({ id: basename(name, ".jsonl"), byModel, firstTs, lastTs })
  }
  return { found: true, dir, sessions }
}

async function reframeSpend() {
  const path = join(HERE, "pilot-usage.jsonl")
  if (!(await exists(path))) return { found: false }
  const byModel = new Map()
  let calls = 0
  for (const line of (await readFile(path, "utf8")).split("\n")) {
    if (!line.trim()) continue
    let r
    try {
      r = JSON.parse(line)
    } catch {
      continue
    }
    calls++
    const acc = byModel.get(r.model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    acc.input += r.input ?? 0
    acc.output += r.output ?? 0
    acc.cacheRead += r.cacheRead ?? 0
    acc.cacheWrite += r.cacheWrite ?? 0
    byModel.set(r.model, acc)
  }
  return { found: true, calls, byModel }
}

// ── Report ──────────────────────────────────────────────────────────────────

// Importing this module (for tests) must not run the report.
if (!process.argv[1] || !import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  // imported — export only
} else {
  const cfg = await loadConfig()
  const vaultRoot = cfg.vault.replace(/\/wiki\/?$/, "")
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
    let total = 0

    const ing = await ingestSpend(vaultRoot)
    if (!ing.found) {
      console.log(`  ingest:  no Claude Code transcripts found for this vault`)
      console.log(`           (looked in ${ing.dir.replace(homedir(), "~")})`)
    } else {
      let sub = 0
      for (const s of ing.sessions)
        for (const [model, u] of s.byModel) {
          const c = cost(model, u)
          if (c === null) unknown.add(model)
          else sub += c
        }
      total += sub
      console.log(`  ingest:  ${money(sub)}  across ${ing.sessions.length} Claude Code session(s)`)
      for (const s of ing.sessions.slice(-5)) {
        const c = [...s.byModel].reduce((t, [m, u]) => t + (cost(m, u) ?? 0), 0)
        const day = (s.lastTs ?? "").slice(0, 10)
        console.log(`             ${money(c)}  ${day}  ${s.id.slice(0, 8)}`)
      }
      if (ing.sessions.length > 5) console.log(`             … and ${ing.sessions.length - 5} more`)
    }

    const ref = await reframeSpend()
    if (!ref.found) {
      console.log(`  publish: nothing recorded yet (pilot-usage.jsonl appears on the first sync)`)
    } else {
      let sub = 0
      for (const [model, u] of ref.byModel) {
        const c = cost(model, u)
        if (c === null) unknown.add(model)
        else sub += c
      }
      total += sub
      console.log(`  publish: ${money(sub)}  across ${ref.calls} page rewrite(s)`)
    }

    console.log("")
    // A zero total from missing data is not a pass. Only claim the gate when
    // something was actually measured.
    const measured = (ing.found && ing.sessions.length) || ref.found
    const verdict = !measured
      ? "✗ NOT MEASURABLE — no usage recorded from either source"
      : total < 100
        ? "✓ under $100"
        : "✗ over $100"
    console.log(`  TOTAL:   ${money(total)}   ${verdict}`)
    if (unknown.size) {
      console.log("")
      console.log(`  ⚠ unpriced model(s), excluded from the total: ${[...unknown].join(", ")}`)
      console.log(`    Add them to PRICES in pilot.mjs.`)
    }
    console.log("")
    console.log(`  Prices cached 2026-06-24; cache reads at 0.1x input, writes at 1.25x.`)
    console.log(`  Treat as an estimate for the gate, not as billing.`)
  }

  console.log("")
}
