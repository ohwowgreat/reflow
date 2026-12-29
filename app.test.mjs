// Tests for the local app's two load-bearing pieces of plumbing.
//
// Neither is safety-critical the way filter.mjs is — nothing here can leak a
// page. Both are *trust*-critical: they decide what the teacher is told about a
// run they cannot otherwise see. A build-log parse that reads a clean publish
// as a failure trains people to ignore the banner; one that reads a failure as
// a success sends them off to give students an address that serves nothing.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { EXIT_MARKER, readBuildLog, verdictOf } from "./build-log.mjs"
import { resolveKey } from "./credentials.mjs"
import { leakProblems } from "./reframe.mjs"

const HERE = import.meta.dirname

// A real log from a successful run against the sample vault, trimmed.
const GOOD =
  "reframe: 1/9 classes/artdes/artdes.md\n" +
  "reframe: 9/9 classes/wos/lesson-plans/wos-w01-is-perception-ever-neutral.md\n" +
  "Published 9 of 13 pages (4 without publish: public stayed private, 9 teacher-notes tails stripped) + the site landing page.\n" +
  "Reframed for students: 0 from cache, 9 rewritten.\n"

// ── The writer and the reader must agree ────────────────────────────────────

test("the marker the server writes is the marker the UI reads", () => {
  // This is the actual regression. The server wrote the marker with a stray
  // control byte in the separator, the UI matched on a space, and a clean
  // 9-page publish was reported to the teacher as "Nothing was published."
  // Round-tripping through EXIT_MARKER is what stops that from recurring.
  for (const code of [0, 1, 2, 143, -1]) {
    const log = `${GOOD}\n${EXIT_MARKER(code)}\n`
    assert.equal(readBuildLog(log).code, code, `round-trip failed for exit ${code}`)
  }
})

test("server.mjs emits the marker through the shared helper, not a literal", () => {
  // If someone re-inlines the string, the round-trip test above stops covering
  // the real output and starts testing itself.
  const src = readFileSync(join(HERE, "server.mjs"), "utf8")
  assert.match(src, /EXIT_MARKER\(code\)/, "server.mjs should build the marker with EXIT_MARKER")
  assert.doesNotMatch(src, /`\\nEXIT:/, "server.mjs should not hand-write the marker")
})

test("no source file carries stray control bytes", () => {
  // Three separate bugs in this project came from control bytes landing inside
  // written source (a regex range, a template separator). They are invisible in
  // every editor and every code review, so they get checked mechanically.
  for (const f of [
    "server.mjs",
    "course-workspace.mjs",
    "build-log.mjs",
    "credentials.mjs",
    "middleware.ts",
    "sync.mjs",
  ]) {
    const bytes = readFileSync(join(HERE, f))
    const bad = [...bytes].filter(
      (c) => (c < 0x09 || (c > 0x0a && c < 0x20) || c === 0x7f) && c !== 0x0d,
    )
    assert.equal(bad.length, 0, `${f} contains ${bad.length} stray control byte(s)`)
  }
})

// ── What the teacher gets told ──────────────────────────────────────────────

test("a clean run reads as ok, with the page count", () => {
  const v = verdictOf(`${GOOD}\n${EXIT_MARKER(0)}\n`)
  assert.equal(v.status, "ok")
  assert.equal(v.published, 9)
  assert.equal(v.total, 13)
})

test("a nonzero exit reads as failed even when pages were published first", () => {
  // sync.mjs can print its summary and then abort. Exit code wins: the run did
  // not finish, so the teacher must not be told the site is ready.
  const v = verdictOf(`${GOOD}\n${EXIT_MARKER(1)}\n`)
  assert.equal(v.status, "failed")
})

test("a warning downgrades a zero exit rather than passing silently", () => {
  const v = verdictOf(
    `reframe: ⚠ classes/x.md reads as teacher prose\n${GOOD}\n${EXIT_MARKER(0)}\n`,
  )
  assert.equal(v.status, "warned")
  assert.equal(v.warned, true)
})

test("a truncated stream is a failure, not a success", () => {
  // If the server dies mid-build the log simply stops. Absent evidence of
  // success is not evidence of success.
  assert.equal(verdictOf(GOOD).status, "failed")
  assert.equal(verdictOf("").status, "failed")
  assert.equal(readBuildLog(GOOD).code, null)
})

test("EXIT appearing inside log prose does not count", () => {
  // The marker is line-anchored, so a page or an error message mentioning it
  // cannot fake a successful build.
  const v = verdictOf(`some tool printed EXIT:0 in a sentence\n${GOOD}`)
  assert.equal(v.status, "failed")
})

// ── Credentials ─────────────────────────────────────────────────────────────

test("resolveKey: the environment wins, and nothing is invented", () => {
  const name = "COURSE_SITE_TEST_KEY_A"
  process.env[name] = "from-env"
  const r = resolveKey(name)
  assert.equal(r.key, "from-env")
  assert.equal(r.where, "the environment")
  delete process.env[name]

  assert.equal(resolveKey("COURSE_SITE_TEST_KEY_MISSING").key, null)
  assert.equal(resolveKey(undefined).key, null)
})

test("resolveKey: a found key is exported so child processes inherit it", () => {
  // The whole bug this fixed: the wizard stored the key in the Keychain, and
  // the app spawned sync.mjs with an environment that had never heard of it.
  const name = "COURSE_SITE_TEST_KEY_B"
  delete process.env[name]
  assert.equal(process.env[name], undefined)
  process.env[name] = "x"
  resolveKey(name)
  assert.equal(process.env[name], "x")
  delete process.env[name]
})

test("doctor and the publish path use one credential lookup", () => {
  // A doctor with its own lookup can report a healthy install that cannot
  // publish, which is worse than no doctor at all.
  const doctor = readFileSync(join(HERE, "doctor.mjs"), "utf8")
  const providers = readFileSync(join(HERE, "providers.mjs"), "utf8")
  for (const [name, src] of [
    ["doctor.mjs", doctor],
    ["providers.mjs", providers],
  ]) {
    assert.match(src, /from "\.\/credentials\.mjs"/, `${name} should import the shared resolver`)
    assert.doesNotMatch(
      src,
      /find-generic-password/,
      `${name} should not read the Keychain directly`,
    )
  }
})

// ── The generated templates must not trip the engine's own tripwires ────────

test("no shipped template carries teacher vocabulary above Teacher notes", async () => {
  // Setup and the app write these pages into a teacher's vault, and the course
  // overview and assessment register are the first two pages anyone publishes.
  // When a template ships engine or vault vocabulary in its student-visible
  // half, the very first publish produces a ⚠ that looks like a tool bug, and
  // teachers learn to click past the warning that exists to protect them.
  //
  // Markers come from reframe.mjs rather than a copy: a second list would drift
  // from the one that actually runs, which is how this class of bug survives.
  const dir = join(import.meta.dirname, "vault-templates")

  const publishable = [
    "assessment-register.md",
    "academic-calendar.md",
    "course-overview-seminar.md",
    "course-overview-studio.md",
    "lesson-plan-seminar.md",
    "lesson-plan-studio.md",
    "unit-plan.md",
  ]

  const found = []
  for (const name of publishable) {
    const file = join(dir, name)
    const raw = readFileSync(file, "utf8")
    // Only the half a student could ever see: above Teacher notes, below the
    // frontmatter (DROP_KEYS strips every internal key before publishing).
    const cut = raw.match(/^##[ \t]+teacher notes\b.*$/im)
    const student = (cut ? raw.slice(0, cut.index) : raw).replace(/^---\n[\s\S]*?\n---\n/, "")
    // TBC is excluded: an unfinished page blocking its own publish is the
    // intended behavior, and the templates say so in their Teacher notes.
    for (const p of leakProblems(student).filter((p) => !/\bTBC\b/.test(p)))
      found.push(`${name}: ${p}`)
  }
  assert.deepEqual(found, [], `templates would trip the tripwire:\n${found.join("\n")}`)
})

// ── The guidance must point at the right next step ──────────────────────────

test("guided next step: an unbuilt change outranks everything", async () => {
  const { nextStep } = await import("./status.mjs")
  const s = { needsBuild: true, hasGit: true, hasRemote: true, dirty: true, ahead: 2, waiting: 5 }
  assert.equal(nextStep(s).id, "build")
})

test("guided next step: a new vault starts with files, not with an empty site", async () => {
  const { nextStep } = await import("./status.mjs")
  const s = { needsBuild: true, builtAt: null, live: 0, materials: 0, waiting: 5 }
  assert.equal(nextStep(s).title, "Add your first files")
  assert.match(nextStep({ ...s, materials: 2 }).title, /read your files/)
  assert.equal(nextStep({ ...s, live: 1 }).id, "build")
  assert.equal(nextStep({ ...s, builtAt: 1 }).id, "build")
})

test("guided next step: built but not online says put it online", async () => {
  const { nextStep } = await import("./status.mjs")
  assert.equal(
    nextStep({
      needsBuild: false,
      hasGit: true,
      hasRemote: true,
      dirty: false,
      ahead: 1,
      waiting: 0,
    }).id,
    "putOnline",
  )
  assert.equal(
    nextStep({
      needsBuild: false,
      hasGit: true,
      hasRemote: true,
      dirty: true,
      ahead: 0,
      waiting: 0,
    }).id,
    "putOnline",
  )
})

test("guided next step: unpublished pages are an option, never a nag", async () => {
  // A page sitting unpublished is a choice. If the guidance nagged about it,
  // a teacher who keeps drafts private forever would learn to ignore the
  // guidance entirely, which costs them the one time it says something urgent.
  const { nextStep } = await import("./status.mjs")
  const n = nextStep({
    needsBuild: false,
    hasGit: true,
    hasRemote: true,
    dirty: false,
    ahead: 0,
    waiting: 7,
  })
  assert.equal(n.id, "current")
  assert.match(n.detail, /which is fine/)
})

test("guided next step: no host connected explains, rather than a dead button", async () => {
  const { nextStep } = await import("./status.mjs")
  assert.equal(
    nextStep({
      needsBuild: false,
      hasGit: true,
      hasRemote: false,
      dirty: true,
      ahead: 0,
      waiting: 0,
    }).id,
    "connect",
  )
})
