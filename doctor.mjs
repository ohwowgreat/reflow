#!/usr/bin/env node
// doctor.mjs — `npm run doctor`. Diagnoses an install in plain language.
//
// Written for the moment something has gone wrong and the person in front of
// the screen is a teacher, not a developer. Every check states what it looked
// at, what it found, and the one command that fixes it. No stack traces, no
// jargon, and never just "failed".
//
// Exit code is 1 if anything is broken, so it also works as a preflight in a
// script. Warnings alone exit 0: they are things to know, not things to fix.

import { readFile, readdir, access, stat } from "node:fs/promises"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { loadConfig, needsSetup } from "./config.mjs"
import { parseCalendar } from "./date-check.mjs"
import { isPublished } from "./filter.mjs"
import { remoteVisibility } from "./host-visibility.mjs"
import { resolveKey } from "./credentials.mjs"
import { hasGitIdentity, IDENTITY_COMMANDS } from "./git-identity.mjs"

const HERE = import.meta.dirname
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

const results = []
const ok = (what, detail) => results.push({ level: "ok", what, detail })
const warn = (what, detail, fix) => results.push({ level: "warn", what, detail, fix })
const bad = (what, detail, fix) => results.push({ level: "bad", what, detail, fix })

async function walk(dir) {
  const out = []
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, e.name)
    if (e.isDirectory()) out.push(...(await walk(full)))
    else if (e.name.endsWith(".md")) out.push(full)
  }
  return out
}

// ── Runtime ─────────────────────────────────────────────────────────────────

const [major] = process.versions.node.split(".").map(Number)
if (major >= 22) ok("Node", `version ${process.versions.node}`)
else
  bad(
    "Node",
    `version ${process.versions.node} is too old`,
    "Install Node 22 or newer from nodejs.org, then run: npm ci",
  )

if (await exists(join(HERE, "node_modules"))) ok("Dependencies", "installed")
else bad("Dependencies", "node_modules is missing", "Run: npm ci")

// ── Config ──────────────────────────────────────────────────────────────────

let cfg
try {
  cfg = await loadConfig()
  ok("Settings", `"${cfg.site.title}", ${cfg.courses.length} course(s)`)
} catch (err) {
  const first = String(err.message)
    .split("\n")
    .slice(1)
    .map((l) => l.trim().replace(/^- /, ""))
    .filter(Boolean)
  bad(
    "Settings",
    first.length ? first.join("; ") : err.message,
    (await needsSetup()) ? "Start the app and it will ask: npm run app" : "Run: npm run setup",
  )
}

// Everything below needs a valid config.
if (cfg) {
  // ── Vault ───────────────────────────────────────────────────────────────
  if (!(await exists(cfg.vault))) {
    bad("Vault", `nothing at ${cfg.vault}`, "The folder moved or was renamed. Run: npm run setup")
  } else {
    const files = await walk(cfg.vault)
    const pages = []
    for (const f of files) {
      const raw = await readFile(f, "utf8")
      pages.push({ f, public: isPublished(f, raw.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "") })
    }
    const pub = pages.filter((p) => p.public).length
    ok("Vault", `${files.length} page(s) at ${cfg.vault}`)
    if (pub === 0)
      warn(
        "Published pages",
        "no page is marked `publish: public`, so the site would be empty",
        "Run `npm run app`, read each page as a student would, and click to publish the ones they should see.",
      )
    else ok("Published pages", `${pub} of ${files.length} marked \`publish: public\``)

    // ── Courses point at real folders ─────────────────────────────────────
    const missing = []
    for (const c of cfg.courses) if (!(await exists(join(cfg.vault, c.dir)))) missing.push(c.dir)
    if (missing.length)
      warn(
        "Courses",
        `${missing.join(", ")} listed in settings but not in the vault`,
        "A course was renamed or removed. Run: npm run setup",
      )
    else if (cfg.courses.length) ok("Courses", cfg.courses.map((c) => c.name).join(", "))

    // ── The calendar the date lint depends on ─────────────────────────────
    const calPath = join(cfg.vault, cfg.calendarPage)
    if (!(await exists(calPath))) {
      warn(
        "Calendar",
        `${cfg.calendarPage} not found`,
        "Dated pages cannot be checked without it, so they will not publish. Create it, or point `calendarPage` at the right file.",
      )
    } else {
      const cal = parseCalendar(await readFile(calPath, "utf8"))
      if (cal.termStart && cal.termEnd) {
        ok(
          "Calendar",
          `term ${cal.termStart} to ${cal.termEnd}, ${cal.holidays.length} holiday period(s)`,
        )
        if (cal.termEnd < new Date().toISOString().slice(0, 10))
          warn(
            "Term dates",
            `the term ended ${cal.termEnd}`,
            "Update term_start/term_end in the calendar page for the new term, or dated pages will read as out of term.",
          )
      } else {
        bad(
          "Calendar",
          `${cfg.calendarPage} has no term_start/term_end`,
          "Add them in Settings in the app. Without them nothing dated can publish, which is the check that stops a wrong date reaching students.",
        )
      }
    }
  }

  // ── Credentials ───────────────────────────────────────────────────────────
  // Same resolver the publish path uses, deliberately: a doctor with its own
  // lookup can pass while the thing it is vouching for fails.
  const keyEnv = cfg.provider.apiKeyEnv
  const { key, where } = resolveKey(keyEnv)
  if (key) ok("AI credentials", `${keyEnv} found in ${where}`)
  else if (cfg.provider.kind === "openai-compatible" && cfg.provider.baseUrl.includes("localhost"))
    ok("AI credentials", "not needed for a local model")
  else
    warn(
      "AI credentials",
      `${keyEnv} not found`,
      "The build will stop at the first new or changed page, because it cannot be rewritten for students. Add one in Settings in the app.",
    )

  // ── Can we actually reach the model? ──────────────────────────────────────
  if (cfg.provider.kind === "openai-compatible") {
    const url = cfg.provider.baseUrl.replace(/\/+$/, "") + "/chat/completions"
    try {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(4000),
      })
      ok("AI server", `${cfg.provider.baseUrl} is reachable`)
    } catch (err) {
      bad(
        "AI server",
        `cannot reach ${cfg.provider.baseUrl} (${err.cause?.code ?? err.name})`,
        "Start the server, or switch provider with: npm run setup",
      )
    }
  }
}

// ── Output state ────────────────────────────────────────────────────────────

const contentDir = join(HERE, "content")
const built = (await walk(contentDir)).length
if (built) {
  const newest = Math.max(
    ...(await Promise.all((await walk(contentDir)).map(async (f) => (await stat(f)).mtimeMs))),
  )
  const days = Math.floor((Date.now() - newest) / 86400000)
  ok("Built site", `${built} page(s), last built ${days === 0 ? "today" : `${days} day(s) ago`}`)
} else {
  warn("Built site", "content/ is empty, nothing has been built yet", "Run: node sync.mjs")
}

// ── Publishing ──────────────────────────────────────────────────────────────

try {
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: HERE,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
  const dirty = execFileSync(
    "git",
    ["status", "--porcelain", "--", ":!content", ":!reframe-cache.json"],
    { cwd: HERE, encoding: "utf8" },
  ).trim()
  if (branch !== "main")
    warn(
      "Automatic publishing",
      `this repo is on "${branch}", not main`,
      "The daily publish only runs from main. Switch with: git checkout main",
    )
  else if (dirty)
    warn(
      "Automatic publishing",
      "there are unsaved changes, so the daily publish will skip",
      "That is deliberate, so a half-finished edit never goes live. Commit when ready: git add -A && git commit",
    )
  else if (!hasGitIdentity(HERE))
    warn(
      "Automatic publishing",
      "git does not know your name yet, so it cannot save a build to send",
      `Run once, with your own details: ${IDENTITY_COMMANDS.join(" && ")}`,
    )
  else ok("Automatic publishing", "ready (clean, on main)")
} catch {
  warn(
    "Automatic publishing",
    "this folder is not a git repository",
    "Publishing needs one. Run: git init && git add -A && git commit -m 'initial'",
  )
}

// ── Is the repository as private as the site? ───────────────────────────────

try {
  const remote = execFileSync("git", ["remote", "get-url", "--push", "origin"], {
    cwd: HERE,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
  if (cfg && cfg.site.password !== false) {
    const visibility = await remoteVisibility(remote)
    if (visibility === "public")
      bad(
        "Repository",
        "it is public, so every page can be read there without the site password",
        "Make it private in its settings on the host, or connect a private one of your own (README, Hosting).",
      )
    else if (visibility === "private") ok("Repository", "private")
    else
      warn(
        "Repository",
        "could not check whether it is private",
        "Open its address in a private browser window. You should be asked to sign in, or told it does not exist.",
      )
  }
} catch {
  // No git, or no destination connected yet: nothing to check.
}

// install-autosync.sh names the job after this directory.
if (process.platform === "darwin") {
  const plist = join(
    process.env.HOME ?? "",
    "Library/LaunchAgents",
    `com.course-site.${HERE.split("/").pop()}.plist`,
  )
  if (await exists(plist)) ok("Daily schedule", `installed, runs at ${cfg?.schedule.hour ?? 18}:00`)
  else
    warn(
      "Daily schedule",
      "not installed",
      "Optional. To publish automatically each day, run: ./install-autosync.sh",
    )
}

// ── Report ──────────────────────────────────────────────────────────────────

const mark = { ok: "  ✓", warn: "  !", bad: "  ✗" }
console.log("")
for (const r of results) {
  console.log(`${mark[r.level]} ${r.what}: ${r.detail}`)
  if (r.fix) console.log(`      → ${r.fix}`)
}

const bads = results.filter((r) => r.level === "bad").length
const warns = results.filter((r) => r.level === "warn").length
console.log("")
if (bads) console.log(`${bads} problem(s) to fix, ${warns} thing(s) to know.`)
else if (warns) console.log(`Everything essential is working. ${warns} thing(s) to know.`)
else console.log("Everything checks out.")
console.log("")
process.exit(bads ? 1 : 0)
