#!/usr/bin/env node
// server.mjs — the local app. `npm run app`
//
// A small HTTP server that runs on the teacher's own machine and serves a
// browser UI. The vault and the teacher's materials stay on this machine: the
// app reads and writes them here and sends them nowhere. Two things leave, and
// both go through the publish pipeline rather than through this file: a build
// sends the pages the teacher approved to the configured model for the
// student-voice rewrite, and "put it online" pushes the finished build to the
// site host.
//
// Deliberately dependency-free (node:http, no framework) and deliberately
// API-shaped: the UI never touches the filesystem, it calls endpoints. That is
// what makes the two upgrade paths cheap —
//
//   → desktop app: Electron wraps this exact server, UI unchanged
//   → hosted:      same endpoints, different storage behind them
//
// Endpoints
//   Read
//   GET  /api/state             site, courses, every page with its checks, materials
//   GET  /api/status            pipeline state and the one recommended next step
//   GET  /api/activity          the last few entries of the vault's log.md
//   GET  /api/page?rel=...      one page: frontmatter, body, teacher-notes split
//   GET  /api/material?rel=...  download one source file from raw/
//
//   Write to the vault (each one is something the teacher clicked)
//   POST /api/approve           grant `publish: public`         {rel}
//   POST /api/unapprove         revoke it                       {rel}
//   POST /api/save              write an edited body            {rel, body}
//   POST /api/courses           create a course                 {name, code, cohort, type}
//   POST /api/courses/trash     move a course to .trash/        {code}
//   POST /api/upload            add a file to raw/<course>/     {course, name, dataBase64}
//   POST /api/materials/trash   move a source file to .trash/   {rel}
//
//   Run (output is streamed, ending in the exit marker from build-log.mjs)
//   POST /api/build             run sync.mjs
//   POST /api/put-online        run put-online.mjs
//   GET  /api/doctor            run doctor.mjs
//
// Nothing here deletes: removing a course or a source file moves it into the
// vault's .trash/ folder. Creating or removing a course also rewrites the
// `courses` list in wiki-site.config.json.

import { createServer } from "node:http"
import { readFile, writeFile, readdir, mkdir, stat, access, rename } from "node:fs/promises"
import { join, relative, extname, basename, dirname, normalize as normPath } from "node:path"
import { spawn, execFileSync } from "node:child_process"
import { CONFIG_PATH, loadConfig } from "./config.mjs"
import { addSourceFile, createCourse, trashCourse } from "./course-workspace.mjs"
import { isPublic, stripTeacherNotes } from "./filter.mjs"
import { loadCalendar, checkPageDates } from "./date-check.mjs"
import { leakProblems } from "./reframe.mjs"
import { EXIT_MARKER } from "./build-log.mjs"
import { nextStep } from "./status.mjs"
import { refusal } from "./request-guard.mjs"

const HERE = import.meta.dirname
const PORT = Number(process.env.PORT ?? 4600)
const cfg = await loadConfig()
const VAULT = cfg.vault
const VAULT_ROOT = VAULT.replace(/\/wiki\/?$/, "")
const RAW = join(VAULT_ROOT, "raw")

const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

// ── Path safety ─────────────────────────────────────────────────────────────
// Every `rel` arrives from the browser. Confine it to the vault: resolve, then
// verify it is still inside. Without this, a crafted rel could read or write
// anywhere the teacher's account can reach.
function safeVaultPath(rel) {
  if (typeof rel !== "string" || !rel.endsWith(".md")) return null
  const full = normPath(join(VAULT, rel))
  if (!full.startsWith(VAULT + "/")) return null
  return full
}

// `raw/` is the teacher's own material, so an upload has more latitude than a
// vault write. It still gets two limits: the filename is reduced to its base
// name, and the destination must be a course the config already knows about.
// Sanitizing an unknown course instead of rejecting it quietly manufactured
// folders (`../../../../tmp` became `raw/tmp/`) that no course would ever read.
const COURSE_DIRS = new Set(cfg.courses.map((c) => c.dir.split("/").pop()).concat("shared"))

function safeRawPath(course, name) {
  const clean = basename(String(name ?? ""))
  if (!clean || clean.startsWith(".")) return null
  if (!COURSE_DIRS.has(String(course ?? ""))) return null
  const dir = normPath(join(RAW, String(course)))
  if (!dir.startsWith(RAW + "/")) return null
  return { dir, full: join(dir, clean) }
}

function safeRawFile(rel) {
  if (typeof rel !== "string" || !rel || rel.split("/").some((p) => !p || p === "." || p === ".."))
    return null
  const course = rel.split("/")[0]
  if (!COURSE_DIRS.has(course)) return null
  const full = normPath(join(RAW, rel))
  if (!full.startsWith(RAW + "/")) return null
  return full
}

// ── Vault reading ───────────────────────────────────────────────────────────

async function walk(dir) {
  const out = []
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, e.name)
    if (e.isDirectory()) out.push(...(await walk(full)))
    else out.push(full)
  }
  return out
}

const splitFrontmatter = (raw) => {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n/)
  return { fm: m?.[1] ?? "", body: m ? raw.slice(m[0].length) : raw, fmLen: m?.[0].length ?? 0 }
}

// What kind of page this is, for grouping in the UI. Bookkeeping pages are
// never publish candidates, so they are listed separately rather than sitting
// in the review queue looking like work.
function classify(rel) {
  if (/^(index|log)\.md$/.test(rel)) return "bookkeeping"
  if (rel.startsWith("shared/")) return "shared"
  if (rel.includes("/lesson-plans/")) return "lesson"
  if (rel.includes("/unit-plans/")) return "unit"
  if (rel.includes("/assessments/")) return "assessment"
  if (rel.startsWith("classes/")) return "overview"
  return "other"
}

const courseOf = (rel) => (cfg.courses.find((c) => rel.startsWith(c.dir + "/")) ?? {}).dir ?? null

async function readVault() {
  const calendar = await loadCalendar(VAULT, cfg.calendarPage)
  const pages = []
  for (const file of await walk(VAULT)) {
    if (!file.endsWith(".md")) continue
    const rel = relative(VAULT, file)
    const raw = await readFile(file, "utf8")
    const { fm, body } = splitFrontmatter(raw)
    const tn = stripTeacherNotes(body)
    // The teacher sees the same date findings the publish gate will enforce,
    // before they try to publish rather than after it blocks them.
    const dateIssues = rel === cfg.calendarPage ? [] : checkPageDates(rel, tn.body, calendar)
    // The same tripwires the publish run will apply, shown while the teacher
    // can still act on them. Finding out after the build that a page reads as
    // teacher prose is finding out too late.
    const leakIssues = leakProblems(
      tn.body.replace(/^---\n[\s\S]*?\n---\n/, ""),
      cfg.leakMarkers ?? [],
      cfg.allowPhrases ?? [],
    )
    pages.push({
      rel,
      title: fm.match(/^title:\s*"?(.+?)"?\s*$/m)?.[1] ?? rel,
      kind: classify(rel),
      course: courseOf(rel),
      approved: isPublic(fm),
      hasTeacherNotes: tn.stripped,
      words: tn.body.split(/\s+/).filter(Boolean).length,
      updated: fm.match(/^last_updated:\s*(\S+)/m)?.[1] ?? null,
      dateIssues,
      leakIssues,
    })
  }
  pages.sort((a, b) => a.rel.localeCompare(b.rel))
  return { pages, calendar }
}

async function materials() {
  const out = []
  for (const file of await walk(RAW)) {
    if (basename(file).startsWith(".")) continue
    const s = await stat(file)
    out.push({
      rel: relative(RAW, file),
      course: relative(RAW, file).split("/")[0],
      name: basename(file),
      size: s.size,
      ext: extname(file).slice(1).toLowerCase(),
      modified: s.mtimeMs,
    })
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

// ── Frontmatter mutation: the approval step ─────────────────────────────────
// This is the one write the app makes to the vault, and it is exactly the
// action the safety model rests on. It sets or clears a single key and touches
// nothing else on the page.
async function setApproval(rel, approve) {
  const full = safeVaultPath(rel)
  if (!full) throw new Error("bad path")
  const raw = await readFile(full, "utf8")
  const { fm, body, fmLen } = splitFrontmatter(raw)
  if (!fmLen) throw new Error("page has no frontmatter")
  const without = fm
    .split("\n")
    .filter((l) => !/^publish:/.test(l))
    .join("\n")
  const next = approve ? `publish: public\n${without}` : without
  await writeFile(full, `---\n${next}\n---\n${body}`)
  return { rel, approved: approve }
}

async function saveBody(rel, body) {
  const full = safeVaultPath(rel)
  if (!full) throw new Error("bad path")
  const raw = await readFile(full, "utf8")
  const { fm, fmLen } = splitFrontmatter(raw)
  if (!fmLen) throw new Error("page has no frontmatter")
  await writeFile(full, `---\n${fm}\n---\n${body.replace(/\s*$/, "\n")}`)
  return { rel, saved: true }
}

// ── Pipeline status: where things stand, and what to do next ────────────────
// The Home tab is built on this. Three consistency states walked in order:
// vault newer than the build → build; build newer than what is online → send;
// otherwise all caught up. Unpublished pages are reported but never nagged.

const gitHere = (args) => {
  try {
    return execFileSync("git", args, {
      cwd: HERE,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    return null
  }
}

async function newestMtime(dir) {
  let t = 0
  for (const f of await walk(dir)) {
    if (!f.endsWith(".md")) continue
    const st = await stat(f).catch(() => null)
    if (st && st.mtimeMs > t) t = st.mtimeMs
  }
  return t
}

async function pipelineStatus() {
  // Course creation/removal also changes the config. In particular, removal
  // can make the newest vault mtime go backwards, so the config timestamp must
  // participate or the app may incorrectly say the old student site is current.
  const configT = (await stat(CONFIG_PATH).catch(() => null))?.mtimeMs ?? 0
  const vaultT = Math.max(await newestMtime(VAULT), configT)
  const builtT = await newestMtime(join(HERE, "content"))
  const hasGit = gitHere(["rev-parse", "--is-inside-work-tree"]) === "true"
  const hasRemote = hasGit && Boolean(gitHere(["remote", "get-url", "origin"]))
  const dirty = hasGit && (gitHere(["status", "--porcelain"]) ?? "") !== ""
  const upstream = hasGit ? gitHere(["rev-parse", "--abbrev-ref", "@{u}"]) : null
  const ahead = upstream ? Number(gitHere(["rev-list", "--count", "@{u}..HEAD"]) ?? 0) : 0

  const { pages } = await readVault()
  const review = pages.filter((p) => p.kind !== "bookkeeping")
  const s = {
    builtAt: builtT || null,
    needsBuild: vaultT > builtT,
    hasGit,
    hasRemote,
    dirty,
    ahead,
    live: review.filter((p) => p.approved).length,
    waiting: review.filter((p) => !p.approved).length,
    materials: (await materials()).length,
    siteUrl:
      cfg.site.baseUrl && !/example\./.test(cfg.site.baseUrl)
        ? "https://" + cfg.site.baseUrl.replace(/^https?:\/\//, "")
        : null,
  }
  return { ...s, next: nextStep(s) }
}

// ── HTTP ────────────────────────────────────────────────────────────────────

const json = (res, code, data) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" })
  res.end(JSON.stringify(data))
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let data = ""
    req.on("data", (c) => {
      data += c
      if (data.length > 25 * 1024 * 1024) reject(new Error("body too large"))
    })
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {})
      } catch (e) {
        reject(e)
      }
    })
  })

// Run a script and stream its output back as it happens, so a build that takes
// a minute shows progress instead of a spinner.
function streamCommand(res, args, env = {}) {
  res.writeHead(200, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  })
  const child = spawn(process.execPath, args, {
    cwd: HERE,
    env: { ...process.env, ...env },
  })
  child.stdout.on("data", (c) => res.write(c))
  child.stderr.on("data", (c) => res.write(c))
  child.on("close", (code) => {
    res.write(`\n${EXIT_MARKER(code)}\n`)
    res.end()
  })
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const path = url.pathname

  const refused = refusal({ method: req.method, path, headers: req.headers })
  if (refused) return json(res, 403, { error: refused })

  try {
    if (path === "/" || path === "/index.html") {
      const html = await readFile(join(HERE, "ui", "index.html"), "utf8")
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // No framing: a page that cannot call the API could still lay this one
        // invisibly under the teacher's cursor and borrow a click.
        "content-security-policy": "frame-ancestors 'none'",
        "x-frame-options": "DENY",
      })
      return res.end(html)
    }

    // The UI imports the same modules the tests do. Confined to this repo's own
    // .mjs files: no directory traversal, no serving the teacher's vault.
    if (path.endsWith(".mjs")) {
      const name = basename(path)
      const full = join(HERE, name)
      if (!(await exists(full))) return json(res, 404, { error: "not found" })
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      })
      return res.end(await readFile(full, "utf8"))
    }

    if (path === "/api/state") {
      const { pages } = await readVault()
      return json(res, 200, {
        site: cfg.site,
        vault: VAULT,
        vaultRoot: VAULT_ROOT,
        courses: cfg.courses,
        calendarPage: cfg.calendarPage,
        pages,
        materials: await materials(),
      })
    }

    if (path === "/api/page") {
      const full = safeVaultPath(url.searchParams.get("rel"))
      if (!full) return json(res, 400, { error: "bad path" })
      const raw = await readFile(full, "utf8")
      const { fm, body } = splitFrontmatter(raw)
      const tn = stripTeacherNotes(body)
      return json(res, 200, {
        rel: url.searchParams.get("rel"),
        frontmatter: fm,
        body,
        studentBody: tn.body,
        teacherNotes: tn.stripped ? body.slice(tn.body.length) : "",
        approved: isPublic(fm),
      })
    }

    if (path === "/api/material") {
      const rel = url.searchParams.get("rel")
      const full = safeRawFile(rel)
      if (!full || !(await exists(full))) return json(res, 404, { error: "file not found" })
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(full))}`,
        "x-content-type-options": "nosniff",
      })
      return res.end(await readFile(full))
    }

    if (req.method === "POST" && path === "/api/courses") {
      const course = await createCourse({
        configPath: CONFIG_PATH,
        cfg,
        vault: VAULT,
        raw: RAW,
        input: await readBody(req),
      })
      COURSE_DIRS.add(basename(course.dir))
      return json(res, 201, { course })
    }

    if (req.method === "POST" && path === "/api/courses/trash") {
      const { code } = await readBody(req)
      const result = await trashCourse({
        configPath: CONFIG_PATH,
        cfg,
        vault: VAULT,
        raw: RAW,
        code,
      })
      COURSE_DIRS.delete(code)
      return json(res, 200, result)
    }

    if (req.method === "POST" && (path === "/api/approve" || path === "/api/unapprove")) {
      const { rel } = await readBody(req)
      return json(res, 200, await setApproval(rel, path === "/api/approve"))
    }

    if (req.method === "POST" && path === "/api/save") {
      const { rel, body } = await readBody(req)
      return json(res, 200, await saveBody(rel, body))
    }

    if (req.method === "POST" && path === "/api/upload") {
      const { course, name, dataBase64 } = await readBody(req)
      const p = safeRawPath(course, name)
      if (!p) return json(res, 400, { error: "bad path" })
      await mkdir(p.dir, { recursive: true })
      // Never replaces a file that is already there; see addSourceFile.
      try {
        const { added } = await addSourceFile(
          p.full,
          Buffer.from(String(dataBase64 ?? ""), "base64"),
        )
        return json(res, 200, { saved: relative(RAW, p.full), added })
      } catch (err) {
        if (err.code === "EEXIST") return json(res, 409, { error: err.message })
        throw err
      }
    }

    if (req.method === "POST" && path === "/api/materials/trash") {
      const { rel } = await readBody(req)
      const full = safeRawFile(rel)
      if (!full || !(await exists(full))) return json(res, 404, { error: "file not found" })
      const stamp = new Date().toISOString().replace(/[:.]/g, "-")
      const trash = join(VAULT_ROOT, ".trash", "files")
      await mkdir(trash, { recursive: true })
      const destination = join(trash, `${stamp}-${basename(full)}`)
      await rename(full, destination)
      return json(res, 200, { trashed: rel })
    }

    if (path === "/api/status") return json(res, 200, await pipelineStatus())

    // The vault keeps an append-only operation log (wiki/log.md). The last few
    // entries are the dashboard's "recent activity": real history, not
    // synthesized events.
    if (path === "/api/activity") {
      const raw = await readFile(join(VAULT, "log.md"), "utf8").catch(() => "")
      const entries = [...raw.matchAll(/^## \[(\d{4}-\d{2}-\d{2})\] (\w+) \| (.+)$/gm)].map(
        (m) => ({ date: m[1], op: m[2], title: m[3].trim() }),
      )
      return json(res, 200, { entries: entries.slice(-8).reverse() })
    }

    if (req.method === "POST" && path === "/api/build")
      return streamCommand(res, [join(HERE, "sync.mjs")])

    if (req.method === "POST" && path === "/api/put-online")
      return streamCommand(res, [join(HERE, "put-online.mjs")])

    if (path === "/api/doctor") return streamCommand(res, [join(HERE, "doctor.mjs")])

    json(res, 404, { error: "not found" })
  } catch (err) {
    json(res, 500, { error: err.message })
  }
})

// The most likely way to start this app twice is closing the window without
// stopping the server, so the busy-port case is a normal Tuesday, not an
// exceptional one. Node's default for it is an unhandled 'error' event and a
// stack trace, which tells a teacher nothing they can act on.
server.on("error", async (err) => {
  if (err.code !== "EADDRINUSE") {
    console.error(`\n  Could not start: ${err.message}\n`)
    process.exit(1)
  }
  // Is the thing already on the port this same app? If so there is nothing
  // wrong at all, and the answer is a link rather than an error.
  const mine = await fetch(`http://127.0.0.1:${PORT}/api/state`)
    .then((r) => r.ok)
    .catch(() => false)
  console.log("")
  if (mine) {
    console.log(`  Already running: http://localhost:${PORT}`)
    console.log(`  Open that link. To restart it instead, quit the other one first.`)
  } else {
    console.log(`  Something else is using port ${PORT}.`)
    console.log(`  Start on a different one:  PORT=4601 npm run app`)
  }
  console.log("")
  process.exit(mine ? 0 : 1)
})

// Bound to 127.0.0.1, not 0.0.0.0: the app is for the person at this machine,
// and must not be reachable from the school network.
server.listen(PORT, "127.0.0.1", () => {
  console.log("")
  console.log(`  ${cfg.site.title}`)
  console.log(`  http://localhost:${PORT}`)
  console.log("")
  console.log(`  vault: ${VAULT_ROOT}`)
  console.log(`  Everything stays on this machine. Ctrl-C to stop.`)
  console.log("")
})
