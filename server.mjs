#!/usr/bin/env node
// server.mjs — the local app. `npm run app`
//
// A small HTTP server that runs on the teacher's own machine and serves a
// browser UI. The vault and the teacher's materials stay on this machine: the
// app reads and writes them here and sends them nowhere. Eight things leave:
// a build sends the pages the teacher approved to the configured model for the
// student-voice rewrite; previewing the student wording sends that one page,
// Teacher notes already cut, to the same model, after asking; drafting a plan
// sends the text of the source files the teacher ticked, and the few vault pages
// listed beside them, to the same model; reading new files sends the same kind of
// thing, to be made into notes, and pictures of any pages that are scans or
// photos, to be copied out; asking a question sends it with what files already
// read that way, and vault pages without their Teacher notes, say about it;
// checking a course for disagreements sends those same files and pages; saving a
// key sends it to the provider it is for, to see that it works; and "put it
// online" pushes the finished build to the site host.
//
// Deliberately framework-free (node:http) and deliberately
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
//   GET  /api/page?rel=...      one page: its text, its version, and as students
//                               would read it, before the rewrite and as last built
//   GET  /api/material?rel=...  download one source file from raw/
//
//   Write to the vault (each one is something the teacher clicked)
//   POST /api/approve           grant `publish: public`         {rel, version}
//   POST /api/unapprove         revoke it                       {rel, version}
//   POST /api/save              write an edited body            {rel, body, version}
//   POST /api/courses           create a course                 {name, code, cohort, meets, type}
//   POST /api/courses/trash     move a course to .trash/        {code}
//   POST /api/upload?course=&name=   add a file to raw/<course>/; the body is the file
//   POST /api/materials/trash   move a source file to .trash/   {rel}
//
//   Ask the model
//   POST /api/preview           rewrite one page as a build would, without
//                               publishing it                   {rel, version}
//
//   Read new files
//   POST /api/notes/check       read the files here and say exactly what would be
//                               sent; sends nothing             {dir, sources}
//   POST /api/notes             read one of them into a private note, and keep
//                               the changes it suggests         {checked, rel}
//   POST /api/changes/accept    make one suggested change       {id}
//   POST /api/changes/skip      drop it                         {id}
//
//   Ask your files
//   GET  /api/ask/options?dir=  what a question would look in; sends nothing.
//                               `dir` is a course, "shared" or "all"
//   POST /api/ask               answer a question               {dir, question, after}
//   POST /api/ask/save          keep an answer, privately       {id}
//
//   Check a course for disagreements
//   GET  /api/check?dir=        what the last check found that still stands, and
//                               what can be seen without a model
//   POST /api/check/prepare     say exactly what would be sent   {dir}
//   POST /api/check             send it, and keep what is found  {checked}
//   POST /api/check/dismiss     "not a problem"                  {id}
//
//   Settings
//   GET  /api/settings          what can be changed; never the key itself
//   POST /api/settings/site     {title, address, spelling}
//   POST /api/settings/dates    the calendar page  {termName, termStart, termEnd, holidays, version}
//   POST /api/settings/key      check a key with its provider, then keep it  {key}
//
//   Draft a plan
//   GET  /api/draft/options?dir=    the course's style and next free numbers
//   POST /api/draft/check       read the chosen files here and say exactly what
//                               would be sent; sends nothing    {dir, kind, sources, ...}
//   POST /api/draft             write a draft, or change one: {checked} or {id, changes}
//   POST /api/draft/save        make it a new, private page     {id}
//
// `version` is what GET /api/page returned. If the page has changed on disk
// since, the write is refused with a 409 rather than landing on top.
//
//   Run (output is streamed, ending in the exit marker from build-log.mjs)
//   POST /api/build             run sync.mjs
//   POST /api/put-online        run put-online.mjs
//   GET  /api/doctor            run doctor.mjs
//
// Nothing here deletes: removing a course or a source file moves it into the
// vault's .trash/ folder. Creating or removing a course also rewrites the
// `courses` list in wiki-site.config.json and the vault's own records of its
// courses (the table in CLAUDE.md, index.md and log.md).
//
// The first time it is opened there is no vault to serve. first-run.mjs answers
// on this port instead, until there is.
//
// Statuses: 4xx is something the person can fix, with a message that says how;
// 500 is a bug here, and is also printed in the terminal.

import { createServer } from "node:http"
import { createReadStream, createWriteStream } from "node:fs"
import { readFile, readdir, mkdir, stat, access, rename, rm } from "node:fs/promises"
import { pipeline } from "node:stream/promises"
import { join, extname, basename, resolve } from "node:path"
import { spawn, execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { cannotListen } from "./app-port.mjs"
import { CONFIG_PATH, loadConfig } from "./config.mjs"
import { firstRun } from "./first-run.mjs"
import { appSettings } from "./settings.mjs"
import { addSourceFile, createCourse, trashCourse } from "./course-workspace.mjs"
import { ANSWERS_FOLDER, isPublished, isPrivateNote, stripTeacherNotes } from "./filter.mjs"
import { answer, gather, saveAnswer, SEND } from "./ask.mjs"
import { brokenLinks, checkStore, prepareCheck, runCheck, stillStands } from "./course-check.mjs"
import { loadCalendar, checkPageDates } from "./date-check.mjs"
import { leakProblems, recordUsage, reframeAll } from "./reframe.mjs"
import { ProviderError } from "./providers.mjs"
import { EXIT_MARKER } from "./build-log.mjs"
import { buildState } from "./build-state.mjs"
import { inside, toRel, vaultRootOf } from "./paths.mjs"
import { cost } from "./pilot.mjs"
import {
  composePage,
  draftOptions,
  prepareDraft,
  prepProblem,
  saveDraft,
  writeDraft,
} from "./plan-draft.mjs"
import {
  applyChange,
  changeStore,
  prepareReading,
  readFiles,
  saveNote,
  stillFits,
  writeNote,
} from "./source-notes.mjs"
import { cannotRead } from "./source-text.mjs"
import { nextStep } from "./status.mjs"
import { refusal } from "./request-guard.mjs"
import { afterRewrite, beforeRewrite, titleOf } from "./student-page.mjs"
import { previewHtml } from "./student-preview.mjs"
import { UserError } from "./user-error.mjs"
import { readPage, saveBody, setApproval, splitFrontmatter } from "./vault-pages.mjs"

const HERE = import.meta.dirname
const PORT = Number(process.env.PORT ?? 4600)
await firstRun(PORT) // asks for what it needs, if nobody has been asked yet
const cfg = await loadConfig()
const VAULT = resolve(cfg.vault)
const VAULT_ROOT = vaultRootOf(cfg.vault)
const RAW = join(VAULT_ROOT, "raw")
const BUILT = join(HERE, "content")
const settings = appSettings({ cfg, configPath: CONFIG_PATH, vault: VAULT })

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
  const full = typeof rel === "string" && rel.endsWith(".md") ? inside(VAULT, rel) : null
  if (!full) throw new UserError("That is not a page in your vault.")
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
  if (!COURSE_DIRS.has(String(course ?? "")))
    throw new UserError("Choose which course this file belongs to.")
  const full = clean && !clean.startsWith(".") ? inside(RAW, `${course}/${clean}`) : null
  if (!full)
    throw new UserError("That file name cannot be used here. Rename the file and try again.")
  return full
}

async function safeRawFile(rel) {
  const parts = typeof rel === "string" ? rel.split("/") : []
  const plain = parts.length > 1 && parts.every((p) => p && p !== "." && p !== "..")
  const full = plain && COURSE_DIRS.has(parts[0]) ? inside(RAW, rel) : null
  if (!full || !(await exists(full))) throw new UserError("File not found.", 404)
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

// What kind of page this is, for grouping in the UI. Bookkeeping pages are
// never publish candidates, so they are listed separately rather than sitting
// in the review queue looking like work.
function classify(rel) {
  if (/^(index|log)\.md$/.test(rel)) return "bookkeeping"
  if (rel.split("/").includes(ANSWERS_FOLDER)) return "answer"
  if (isPrivateNote(rel)) return "source"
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
    const rel = toRel(VAULT, file)
    const raw = await readFile(file, "utf8")
    const { fm, body } = splitFrontmatter(raw)
    const tn = stripTeacherNotes(body)
    // The teacher sees the same date findings the publish gate will enforce,
    // before they try to publish rather than after it blocks them.
    // A note on a source file repeats that file's dates, right or wrong, and is
    // never published, so neither check has anything to say about it.
    const note = isPrivateNote(rel)
    const dateIssues =
      note || rel === cfg.calendarPage ? [] : checkPageDates(rel, tn.body, calendar)
    // The same tripwires the publish run will apply, shown while the teacher
    // can still act on them. Finding out after the build that a page reads as
    // teacher prose is finding out too late.
    const leakIssues = note
      ? []
      : leakProblems(tn.body, cfg.leakMarkers ?? [], cfg.allowPhrases ?? [])
    pages.push({
      rel,
      title: titleOf(fm) ?? rel,
      kind: classify(rel),
      course: courseOf(rel),
      approved: isPublished(rel, fm),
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
  const read = await readFiles({
    vault: VAULT,
    raw: RAW,
    dirs: [...cfg.courses.map((c) => c.dir), "shared"],
  })
  for (const file of await walk(RAW)) {
    if (basename(file).startsWith(".")) continue
    const s = await stat(file)
    const rel = toRel(RAW, file)
    out.push({
      rel,
      course: rel.split("/")[0],
      name: basename(file),
      size: s.size,
      ext: extname(file).slice(1).toLowerCase(),
      readable: !cannotRead(file),
      instead: cannotRead(file),
      note: read.get(rel)?.note ?? null,
      changed: read.get(rel)?.changed ?? false,
      modified: s.mtimeMs,
    })
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

const NOTE_IS_PRIVATE =
  "Notes on your files and saved answers are only for you, so they cannot be published."

// ── One page, as students would read it ─────────────────────────────────────

// The public pages, plus `rel` itself: a preview answers "if I published this".
async function publishedWith(rel) {
  const targets = new Set([rel.replace(/\.md$/, "")])
  const titles = new Map()
  for (const file of await walk(VAULT)) {
    if (!file.endsWith(".md")) continue
    const target = toRel(VAULT, file).replace(/\.md$/, "")
    const { fm } = splitFrontmatter(await readFile(file, "utf8"))
    if (isPublished(target, fm)) targets.add(target)
    if (targets.has(target) && titleOf(fm)) titles.set(target, titleOf(fm))
  }
  return { targets, titles }
}

async function studentPage(rel, body) {
  const { targets, titles } = await publishedWith(rel)
  const page = beforeRewrite({
    rel,
    body,
    publishedTargets: targets,
    redirects: cfg.linkRedirects,
  })
  return { page: { rel, body: page.body, practice: page.practice }, titles, notes: page.notes }
}

// The page as the last build wrote it: the only place the student wording of a
// published page exists. `stale` when the vault page is newer.
async function builtPage(rel, full) {
  const built = inside(BUILT, rel)
  const at = built && (await stat(built).catch(() => null))
  if (!at) return null
  const { body } = splitFrontmatter(await readFile(built, "utf8"))
  return { html: previewHtml(body), stale: (await stat(full)).mtimeMs > at.mtimeMs }
}

// Runs the build's own rewrite on one page, checks included. The result is
// kept, so building the page afterwards costs nothing and publishes the same
// words. It is kept apart from the build's cache, which is committed and sent
// to the host: a page someone only previewed is still private.
async function previewRewrite(rel, version) {
  if (isPrivateNote(rel)) throw new UserError(NOTE_IS_PRIVATE)
  const { body, version: now } = await readPage(safeVaultPath(rel))
  if (version !== now)
    throw new UserError("This page changed on disk after you opened it. Open it again first.", 409)
  const { page, titles } = await studentPage(rel, body)
  const calendar = await loadCalendar(VAULT, cfg.calendarPage)
  const dates =
    rel === cfg.calendarPage ? [] : checkPageDates(rel, page.body + "\n" + page.practice, calendar)
  // The build stops here too, before spending anything.
  if (dates.length)
    throw new UserError("Fix the dates on this page first. The build needs them right.")
  const said = []
  try {
    if (!cfg.skipReframe.includes(rel))
      await reframeAll([page], {
        cachePath: join(HERE, "preview-cache.json"),
        alsoReadFrom: join(HERE, "reframe-cache.json"),
        usagePath: join(HERE, "pilot-usage.jsonl"),
        prune: false,
        provider: cfg.provider,
        spelling: cfg.site.spelling,
        extraMarkers: cfg.leakMarkers,
        allowPhrases: cfg.allowPhrases,
        calendar,
        log: (line) => said.push(line),
      })
  } catch (err) {
    if (err instanceof ProviderError) throw new UserError(err.message, 502)
    throw err
  }
  return {
    html: previewHtml(afterRewrite(page, titles)),
    warnings: said.some((l) => l.includes("⚠"))
      ? said.filter((l) => !/^reframe: \d+\//.test(l))
      : [],
  }
}

// ── Drafting a plan ─────────────────────────────────────────────────────────
// Two steps on purpose. The first reads the files on this machine and says what
// would be sent; only the second sends it, and it sends what the first one
// showed. Both are kept in memory: an unsaved draft is not part of the vault,
// and what gets saved is what the model wrote and this server checked, not
// whatever a browser posts back.

const PROVIDER = cfg.provider
const checkedDrafts = new Map()
const writtenDrafts = new Map()
const keep = (map, value) => {
  const id = randomUUID()
  map.set(id, value)
  if (map.size > 30) map.delete(map.keys().next().value)
  return id
}

// Saving touches the index, the log and git, so only one save runs at a time.
let lastSave = Promise.resolve()
const inTurn = (save) => {
  const mine = lastSave.then(save)
  lastSave = mine.catch(() => {})
  return mine
}

function modelName() {
  if (PROVIDER.kind === "anthropic") return `Claude (${PROVIDER.model})`
  const { hostname, host } = new URL(PROVIDER.baseUrl)
  return /^(localhost|127\.|\[?::1)/.test(hostname)
    ? `${PROVIDER.model}, running on this computer`
    : `${PROVIDER.model} at ${host}`
}

// From a short draft that is right first time to a long one that needs a second
// try. Null when the model's price is not known: no figure beats a wrong one.
function costRange(chars, [short, long] = [2500, 9000]) {
  const usage = (output) => ({ input: Math.ceil(chars / 3), output, cacheRead: 0, cacheWrite: 0 })
  if (PROVIDER.kind !== "anthropic") return null
  const low = cost(PROVIDER.model, usage(short))
  return low === null ? null : { low, high: 2 * cost(PROVIDER.model, usage(long)) }
}

// The files a request names, each confined to raw/ and to this class or Shared.
async function chosenSources(input) {
  const code = basename(String(input.dir ?? ""))
  const sources = []
  for (const rel of Array.isArray(input.sources) ? new Set(input.sources) : []) {
    const full = await safeRawFile(rel)
    if (![code, "shared"].includes(rel.split("/")[0]))
      throw new UserError("Choose files from this course or from Shared.")
    sources.push({ rel, full })
  }
  return sources
}

const fileSummary = (f) => ({
  rel: f.rel,
  problem: f.problem ?? null,
  words: f.text ? f.text.split(/\s+/).filter(Boolean).length : 0,
  // Pages that go as pictures, of how many.
  pictures: f.pictures?.length ?? 0,
  pages: f.pages?.length ?? 0,
  remark: f.remark ?? null,
})

const SCANS = join(HERE, "scan-text")

async function checkDraft(input) {
  const sources = await chosenSources(input)
  const prep = await prepareDraft({
    cfg,
    vault: VAULT,
    root: VAULT_ROOT,
    input,
    sources,
    scans: SCANS,
  })
  const problem = prepProblem(prep)
  return {
    checked: problem ? null : keep(checkedDrafts, prep),
    problem,
    to: modelName(),
    files: prep.files.map(fileSummary),
    pages: [...prep.pages, ...prep.notes].map((p) => ({ rel: p.rel, title: p.title })),
    dates: prep.when.dates,
    skipped: prep.when.skipped,
    short: prep.when.short,
    cost: costRange(prep.chars),
  }
}

async function draftPlan({ checked, id, changes }) {
  const before = id ? writtenDrafts.get(id) : null
  const prep = before?.prep ?? checkedDrafts.get(checked)
  if (!prep) throw new UserError("That is no longer in memory. Check what will be sent again.", 404)
  const asked = String(changes ?? "").trim()
  if (before && !asked) throw new UserError("Say what should be different.")
  if (asked.length > 5000) throw new UserError("Keep the changes under 5,000 characters.")
  const written = await writeDraft(prep, {
    provider: PROVIDER,
    earlier: before ? { ...before.reply, changes: asked } : undefined,
    onUsage: (rows) => recordUsage(join(HERE, "pilot-usage.jsonl"), PROVIDER, rows, "draft"),
  })
  const { problems, ...reply } = written
  const page = composePage(prep, reply)
  const { body } = splitFrontmatter(page.text)
  return {
    id: keep(writtenDrafts, { prep, reply }),
    title: page.title,
    rel: page.rel,
    html: previewHtml(stripTeacherNotes(body).body),
    notesHtml: previewHtml(body.slice(stripTeacherNotes(body).body.length)),
    problems,
  }
}

async function keepDraft(id) {
  const draft = writtenDrafts.get(id)
  if (!draft) throw new UserError("That draft is no longer in memory, or is already saved.", 404)
  writtenDrafts.delete(id) // a second click must not save it twice
  try {
    return await inTurn(() => saveDraft({ vault: VAULT, root: VAULT_ROOT, ...draft }))
  } catch (err) {
    writtenDrafts.set(id, draft)
    throw err
  }
}

// ── Reading new files ───────────────────────────────────────────────────────
// The same two steps as drafting, then one request per file, so a long batch
// shows its progress and one bad file does not lose the others.

const checkedReadings = new Map()
const pendingChanges = changeStore(join(HERE, "pending-changes.json"))

// A page sent as a picture is about 4,200 tokens at the size used.
function readingCost(file) {
  const note = costRange(file.chars, [1200, 5000])
  const n = file.pictures?.length ?? 0
  if (!note || !n) return note
  const copy = (words) =>
    cost(PROVIDER.model, { input: 4200, output: words, cacheRead: 0, cacheWrite: 0 }) * n
  return { low: note.low + copy(300), high: note.high + copy(1200) }
}

async function checkReading(input) {
  const sources = await chosenSources(input)
  const prep = await prepareReading({
    cfg,
    vault: VAULT,
    dir: input.dir,
    sources,
    scans: SCANS,
  })
  const good = prep.files.filter((f) => !f.problem)
  const costs = good.map(readingCost)
  const sum = (k) => costs.reduce((n, c) => n + c[k], 0)
  return {
    checked: good.length ? keep(checkedReadings, prep) : null,
    problem: good.length ? null : "None of these files can be read.",
    to: modelName(),
    files: prep.files.map(fileSummary),
    pages: prep.pages.map((p) => ({ rel: p.rel, title: p.title })),
    cost: costs.every(Boolean) && costs.length ? { low: sum("low"), high: sum("high") } : null,
  }
}

async function readSource({ checked, rel }) {
  const prep = checkedReadings.get(checked)
  const file = prep?.files.find((f) => f.rel === rel && !f.problem)
  if (!file) throw new UserError("That is no longer in memory. Check what will be sent again.", 404)
  if (file.busy) throw new UserError("This file is being read, or has been already.", 409)
  file.busy = true
  try {
    const reply = await writeNote(prep, file, {
      vault: VAULT,
      provider: PROVIDER,
      pending: await pendingChanges.list(),
      scans: SCANS,
      onUsage: (rows) => recordUsage(join(HERE, "pilot-usage.jsonl"), PROVIDER, rows, "read"),
    })
    const saved = await inTurn(() =>
      saveNote({ vault: VAULT, root: VAULT_ROOT, prep, file, reply }),
    )
    const titles = new Map(prep.pages.map((p) => [p.rel, p.title]))
    await pendingChanges.add(
      reply.changes.map((c) => ({
        ...c,
        id: randomUUID(),
        dir: prep.course.dir,
        title: titles.get(c.rel) ?? c.rel,
        from: rel,
      })),
    )
    return { ...saved, problems: reply.problems, changes: reply.changes.length }
  } catch (err) {
    file.busy = false
    throw err
  }
}

// ── Asking ──────────────────────────────────────────────────────────────────
// No list to confirm before each question, because nothing new can be in it: a
// file is looked in only if the teacher has already agreed to send it, by having
// it read, and it has not changed since. The screen says what is looked in and
// where it goes.

const givenAnswers = new Map()

async function askScope(dir, { blanks } = {}) {
  const course = cfg.courses.find((c) => c.dir === dir)
  if (!course && !["shared", "all"].includes(dir))
    throw new UserError("Choose which course to ask about.")
  const all = dir === "all"
  const codes = [course && basename(dir), "shared"]
  const files = (await materials()).filter((f) => f.readable && (all || codes.includes(f.course)))
  const { pages, calendar } = await readVault()
  const known = files.filter((f) => f.note && !f.changed)
  return {
    course: course ?? { dir: "shared", name: all ? "All courses" : "Shared" },
    about: course
      ? `${course.name}${course.cohort ? ` (${course.cohort})` : ""}`
      : all
        ? "all of their courses"
        : "what their courses share",
    calendar,
    unread: files.filter((f) => !known.includes(f)).map((f) => f.rel),
    pages,
    material: await gather({
      blanks,
      vault: VAULT,
      scans: SCANS,
      files: known.map((f) => ({ rel: f.rel, full: join(RAW, f.rel), note: f.note })),
      pages: pages
        .filter((p) => !["bookkeeping", "source", "answer"].includes(p.kind))
        .filter((p) => all || !p.course || p.course === dir)
        .map((p) => p.rel),
    }),
  }
}

async function askOptions(dir) {
  const { material, unread } = await askScope(dir)
  const of = (kind) => material.docs.filter((d) => d.kind === kind)
  return {
    to: modelName(),
    files: of("file").map((d) => d.rel),
    pages: of("page").map((d) => d.title),
    unread: [...unread, ...material.unopened],
    cost: material.docs.length ? costRange(Math.min(material.chars, SEND), [200, 1500]) : null,
  }
}

async function askFiles({ dir, question, after }) {
  const before = after ? givenAnswers.get(after) : null
  if (after && before?.dir !== dir)
    throw new UserError("That conversation is no longer in memory. Start a new one.", 404)
  const { course, about, calendar, material } = await askScope(dir)
  const earlier = before ? [...before.earlier, before.reply] : []
  const reply = await answer(material, question, {
    about,
    calendar,
    earlier,
    spelling: cfg.site.spelling,
    provider: PROVIDER,
    onUsage: (rows) => recordUsage(join(HERE, "pilot-usage.jsonl"), PROVIDER, rows, "ask"),
  })
  const { body, ...shown } = reply
  return {
    ...shown,
    id: keep(givenAnswers, { dir, course, earlier, reply }),
    html: previewHtml(body),
  }
}

async function keepAnswer(id) {
  const given = givenAnswers.get(id)
  if (!given) throw new UserError("That answer is no longer in memory. Ask again.", 404)
  // Held, not dropped: a follow-up still needs it, and a second click must not
  // save it twice.
  given.saved ??= inTurn(() => saveAnswer({ vault: VAULT, root: VAULT_ROOT, ...given })).catch(
    (err) => {
      given.saved = null
      throw err
    },
  )
  return given.saved
}

// ── Checking a course ───────────────────────────────────────────────────────
// Looks in what a question looks in, on the same terms. It sends far more at
// once, so unlike a question it says what and how much before it does.

const checkedCourses = new Map()
const courseChecks = checkStore(join(HERE, "course-checks.json"))

const checkScope = (dir) => {
  if (dir === "all") throw new UserError("Choose one course to check.")
  return askScope(dir, { blanks: true })
}

async function courseCheck(dir) {
  const { material, unread, pages } = await checkScope(dir)
  const { findings, settled: _, ...last } = await courseChecks.get(dir)
  const standing = findings.filter((f) => stillStands(f, material.docs))
  const mine = pages.filter((p) => material.docs.some((d) => d.rel === p.rel))
  return {
    ...last,
    findings: standing,
    sorted: (last.total ?? 0) - standing.length,
    unread: [...unread, ...material.unopened],
    ready: material.docs.some((d) => d.kind === "file"),
    local: [
      ...mine.flatMap((p) =>
        p.dateIssues.map((t) => ({
          rel: p.rel,
          title: p.title,
          text: t.replace(/^date check: \S+ — /, ""),
        })),
      ),
      ...brokenLinks(
        material.docs.filter((d) => d.kind === "page"),
        pages.map((p) => p.rel),
      ),
    ],
  }
}

async function prepareCourseCheck(dir) {
  const { material, about, calendar, pages } = await checkScope(dir)
  if (!material.docs.some((d) => d.kind === "file"))
    throw new UserError("Have your AI read a file first, so there is something to compare.")
  const kinds = (...wanted) => pages.filter((p) => wanted.includes(p.kind)).map((p) => p.rel)
  const prep = prepareCheck({
    docs: material.docs,
    core: [cfg.calendarPage, ...kinds("overview", "assessment", "unit")],
    // Only this course's own pages: a shared page is not one course's to change.
    targets: material.docs
      .map((d) => d.rel)
      .filter((rel) => dir !== "shared" && rel.startsWith(`${dir}/`)),
  })
  const costs = prep.chars.map((n) => costRange(n, [500, 4000]))
  const sum = (k) => costs.reduce((n, c) => n + c[k], 0)
  return {
    checked: keep(checkedCourses, { dir, prep, about, calendar }),
    to: modelName(),
    files: prep.docs.filter((d) => d.kind === "file").map(fileSummary),
    pages: prep.docs.filter((d) => d.kind === "page").map((d) => ({ rel: d.rel, title: d.title })),
    prior: prep.prior,
    cost: costs.every(Boolean) ? { low: sum("low"), high: sum("high") } : null,
  }
}

async function checkCourse(checked) {
  const ready = checkedCourses.get(checked)
  if (!ready)
    throw new UserError("That is no longer in memory. Check what will be sent again.", 404)
  checkedCourses.delete(checked) // a second click must not pay twice
  const { dir, prep, about, calendar } = ready
  const before = await courseChecks.get(dir)
  const old = new Set(before.findings.map((f) => f.changeId).filter(Boolean))
  const { findings, ...rest } = await runCheck(prep, {
    about,
    calendar,
    settled: before.settled,
    pending: (await pendingChanges.list()).filter((c) => !old.has(c.id)),
    spelling: cfg.site.spelling,
    provider: PROVIDER,
    onUsage: (rows) => recordUsage(join(HERE, "pilot-usage.jsonl"), PROVIDER, rows, "check"),
  })
  // The new list takes the place of the old one, its suggested fixes included.
  for (const id of old) await pendingChanges.remove(id)
  const changes = []
  const kept = findings.map(({ change, ...f }) => {
    if (!change) return f
    const id = randomUUID()
    changes.push({
      ...change,
      id,
      dir,
      title: prep.docs.find((d) => d.rel === change.rel)?.title ?? change.rel,
      from: f.quotes.find((q) => q.kind === "file")?.rel ?? null,
    })
    return { ...f, changeId: id }
  })
  await pendingChanges.add(changes)
  await courseChecks.save(dir, { ...rest, total: kept.length, findings: kept })
  return { found: kept.length }
}

async function dismissFinding(id) {
  const finding = await courseChecks.dismiss(id)
  if (!finding) throw new UserError("That has already been dealt with.", 404)
  if (finding.changeId) await pendingChanges.remove(finding.changeId)
  return { dismissed: true }
}

async function waitingChanges() {
  const all = await pendingChanges.list()
  return Promise.all(all.map(async (c) => ({ ...c, fits: await stillFits(VAULT, c) })))
}

const acceptChange = (id) =>
  inTurn(async () => {
    const change = (await pendingChanges.list()).find((c) => c.id === id)
    if (!change) throw new UserError("That suggestion has already been dealt with.", 404)
    // The list is a file on disk. Its paths get the same check as a request's.
    safeVaultPath(change.rel)
    await applyChange({ vault: VAULT, root: VAULT_ROOT, change })
    await pendingChanges.remove(id)
    await courseChecks.fixed(id)
    return { rel: change.rel }
  })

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

async function pipelineStatus() {
  const built = await buildState({ vault: VAULT, content: BUILT, configPath: CONFIG_PATH })
  const hasGit = gitHere(["rev-parse", "--is-inside-work-tree"]) === "true"
  const hasRemote = hasGit && Boolean(gitHere(["remote", "get-url", "origin"]))
  const dirty = hasGit && (gitHere(["status", "--porcelain"]) ?? "") !== ""
  const upstream = hasGit ? gitHere(["rev-parse", "--abbrev-ref", "@{u}"]) : null
  const ahead = upstream ? Number(gitHere(["rev-list", "--count", "@{u}..HEAD"]) ?? 0) : 0

  const { pages } = await readVault()
  const review = pages.filter((p) => p.kind !== "bookkeeping")
  const s = {
    ...built,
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

const MAX_JSON = 10 * 1024 * 1024
const MAX_UPLOAD = 4 * 1024 ** 3

async function readBody(req) {
  // Joined as bytes, then decoded once: decoding piece by piece breaks any
  // accented letter that happens to straddle two pieces.
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_JSON) throw new UserError("That is too long to save from here.", 413)
    chunks.push(chunk)
  }
  try {
    return size ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) ?? {}) : {}
  } catch {
    throw new UserError("The app sent something this server could not read.")
  }
}

// Straight to disk, so the size of a file is no longer the size of the memory
// it needs. It lands under a hidden temporary name (which the file list skips)
// and only a complete one is given its own.
let uploads = 0
async function receiveFile(req, course, name) {
  const full = safeRawPath(course, name)
  if (Number(req.headers["content-length"]) > MAX_UPLOAD)
    throw new UserError("That file is over 4 GB. Copy it into the folder yourself instead.", 413)
  const dir = join(RAW, course)
  await mkdir(dir, { recursive: true })
  const part = join(dir, `.upload-${process.pid}-${++uploads}.part`)
  try {
    await pipeline(req, createWriteStream(part, { flags: "wx" }))
    const { added } = await addSourceFile(full, part)
    return { saved: toRel(RAW, full), added }
  } catch (err) {
    if (err.code === "ENOSPC") throw new UserError("There is no room left on this disk.", 507)
    throw err
  } finally {
    await rm(part, { force: true })
  }
}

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
    // .mjs files, here or in ui/: no directory traversal, no serving the
    // teacher's vault.
    if (path.endsWith(".mjs")) {
      const name = basename(path)
      const full = join(HERE, path.startsWith("/ui/") ? "ui" : "", name)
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
        changes: await waitingChanges(),
        unfinished: await settings.unfinished(),
      })
    }

    if (path === "/api/page") {
      const rel = url.searchParams.get("rel")
      const full = safeVaultPath(rel)
      const { fm, body, version } = await readPage(full)
      const { page, titles, notes } = await studentPage(rel, body)
      const approved = isPublished(rel, fm)
      return json(res, 200, {
        rel,
        frontmatter: fm,
        body,
        version,
        approved,
        hasTeacherNotes: notes.stripped,
        plainHtml: previewHtml(afterRewrite(page, titles)),
        built: approved ? await builtPage(rel, full) : null,
        // Pages already written for students are never rewritten.
        rewrites: !cfg.skipReframe.includes(rel) && !isPrivateNote(rel),
      })
    }

    if (req.method === "POST" && path === "/api/preview") {
      const { rel, version } = await readBody(req)
      return json(res, 200, await previewRewrite(rel, version))
    }

    if (path === "/api/draft/options")
      return json(
        res,
        200,
        await draftOptions({
          cfg,
          vault: VAULT,
          root: VAULT_ROOT,
          dir: url.searchParams.get("dir"),
        }),
      )

    if (req.method === "POST" && path === "/api/draft/check")
      return json(res, 200, await checkDraft(await readBody(req)))

    if (req.method === "POST" && path === "/api/draft")
      return json(res, 200, await draftPlan(await readBody(req)))

    if (req.method === "POST" && path === "/api/draft/save")
      return json(res, 201, await keepDraft((await readBody(req)).id))

    if (req.method === "POST" && path === "/api/notes/check")
      return json(res, 200, await checkReading(await readBody(req)))

    if (req.method === "POST" && path === "/api/notes")
      return json(res, 201, await readSource(await readBody(req)))

    if (path === "/api/settings") return json(res, 200, await settings.read())
    if (req.method === "POST" && path === "/api/settings/site")
      return json(res, 200, await settings.saveSite(await readBody(req)))
    if (req.method === "POST" && path === "/api/settings/dates")
      return json(res, 200, await settings.saveDates(await readBody(req)))
    if (req.method === "POST" && path === "/api/settings/key")
      return json(res, 200, await settings.saveKey(await readBody(req)))

    if (path === "/api/check" && req.method === "GET")
      return json(res, 200, await courseCheck(url.searchParams.get("dir")))

    if (req.method === "POST" && path === "/api/check/prepare")
      return json(res, 200, await prepareCourseCheck((await readBody(req)).dir))

    if (req.method === "POST" && path === "/api/check")
      return json(res, 200, await checkCourse((await readBody(req)).checked))

    if (req.method === "POST" && path === "/api/check/dismiss")
      return json(res, 200, await dismissFinding((await readBody(req)).id))

    if (path === "/api/ask/options")
      return json(res, 200, await askOptions(url.searchParams.get("dir")))

    if (req.method === "POST" && path === "/api/ask")
      return json(res, 200, await askFiles(await readBody(req)))

    if (req.method === "POST" && path === "/api/ask/save")
      return json(res, 201, await keepAnswer((await readBody(req)).id))

    if (req.method === "POST" && path === "/api/changes/accept")
      return json(res, 200, await acceptChange((await readBody(req)).id))

    if (req.method === "POST" && path === "/api/changes/skip") {
      await pendingChanges.remove((await readBody(req)).id)
      return json(res, 200, { skipped: true })
    }

    if (path === "/api/material") {
      const full = await safeRawFile(url.searchParams.get("rel"))
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(full))}`,
        "x-content-type-options": "nosniff",
      })
      return await pipeline(createReadStream(full), res)
    }

    if (req.method === "POST" && path === "/api/courses") {
      const { course, notes } = await createCourse({
        configPath: CONFIG_PATH,
        cfg,
        vault: VAULT,
        raw: RAW,
        input: await readBody(req),
      })
      COURSE_DIRS.add(basename(course.dir))
      return json(res, 201, { course, notes })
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
      const { rel, version } = await readBody(req)
      const approved = path === "/api/approve"
      if (approved && isPrivateNote(String(rel))) throw new UserError(NOTE_IS_PRIVATE)
      return json(res, 200, {
        rel,
        approved,
        version: await setApproval(safeVaultPath(rel), approved, version),
      })
    }

    if (req.method === "POST" && path === "/api/save") {
      const { rel, body, version } = await readBody(req)
      return json(res, 200, { rel, version: await saveBody(safeVaultPath(rel), body, version) })
    }

    if (req.method === "POST" && path === "/api/upload")
      return json(
        res,
        200,
        await receiveFile(req, url.searchParams.get("course"), url.searchParams.get("name")),
      )

    if (req.method === "POST" && path === "/api/materials/trash") {
      const { rel } = await readBody(req)
      const full = await safeRawFile(rel)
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
    // A download that broke off halfway has already sent its headers.
    if (res.headersSent) return res.destroy()
    // A refused upload may still be arriving. Read and drop the rest, or the
    // browser sees a broken connection instead of the reason.
    if (!req.complete) req.resume()
    if (err instanceof UserError) return json(res, err.status, { error: err.message, ...err.extra })
    console.error(err)
    json(res, 500, { error: err.message })
  }
})

server.on("error", (err) => cannotListen(err, PORT))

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
