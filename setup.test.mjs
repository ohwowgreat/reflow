// Tests for what the setup wizard produces.
//
// The prompts themselves are driven by a human and verified by hand. What is
// worth locking down is the artifact: whatever answers someone gives, the
// config the wizard writes must be one `loadConfig` accepts. Without this, a
// drift between the two files turns into a teacher seeing a validation error
// immediately after a setup that appeared to succeed.

import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile, mkdtemp } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { loadConfig } from "./config.mjs"

// The exact shape setup.mjs assembles, kept in step with it by these tests.
function wizardConfig({
  title = "Ms Okafor's Courses",
  baseUrl = "example.vercel.app",
  password = true,
  spelling = "US",
  vault = "/tmp/vault/wiki",
  calendarPage = "shared/academic-calendar.md",
  courses = [{ dir: "classes/artdes", name: "Studio Art", cohort: "Grade 10" }],
  provider = { kind: "anthropic", model: "claude-opus-4-8", apiKeyEnv: "ANTHROPIC_API_KEY" },
} = {}) {
  return {
    site: { title, baseUrl, password, spelling },
    vault,
    calendarPage,
    courses,
    schedule: { hour: 18 },
    provider,
    leakMarkers: [],
    linkRedirects: {},
    skipReframe: [],
  }
}

async function loadWritten(cfg) {
  const dir = await mkdtemp(join(tmpdir(), "wizard-"))
  const path = join(dir, "wiki-site.config.json")
  await writeFile(path, JSON.stringify(cfg, null, 2) + "\n")
  return loadConfig(path)
}

test("the wizard's config loads: Claude, password on", async () => {
  const cfg = await loadWritten(wizardConfig())
  assert.equal(cfg.site.title, "Ms Okafor's Courses")
  assert.equal(cfg.site.password, true)
  assert.equal(cfg.provider.apiKeyEnv, "ANTHROPIC_API_KEY")
  // sync.mjs relies on this default being filled in.
  assert.equal(cfg.courses[0].overview, "classes/artdes/artdes")
})

test("the wizard's config loads: local model, no password, UK spelling", async () => {
  const cfg = await loadWritten(
    wizardConfig({
      password: false,
      spelling: "UK",
      provider: {
        kind: "openai-compatible",
        baseUrl: "http://localhost:11434/v1",
        model: "llama3.1:8b",
        apiKeyEnv: "REFRAME_API_KEY",
      },
    }),
  )
  assert.equal(cfg.site.password, false)
  assert.equal(cfg.site.spelling, "UK")
  assert.equal(cfg.provider.baseUrl, "http://localhost:11434/v1")
})

test("the wizard's config loads with no courses selected", async () => {
  // Legitimate on day one: the vault exists but no course is ready to publish.
  const cfg = await loadWritten(wizardConfig({ courses: [] }))
  assert.deepEqual(cfg.courses, [])
})

test("a course name with punctuation survives the round trip", async () => {
  const cfg = await loadWritten(
    wizardConfig({
      courses: [{ dir: "classes/art", name: 'Art & Design: "Making"', cohort: "Grade 10" }],
    }),
  )
  assert.equal(cfg.courses[0].name, 'Art & Design: "Making"')
})

test("the shipped placeholder config is rejected, so setup is not optional", async () => {
  // A fresh clone must not appear to work: the doctor and the first sync both
  // have to say "run setup" rather than fail obscurely later.
  await assert.rejects(
    () => loadWritten(wizardConfig({ vault: "/ABSOLUTE/PATH/TO/your-vault/wiki" })),
    /placeholder path/,
  )
})

// ── The course picker's pre-selection ───────────────────────────────────────

// Extracted from setup.mjs so the branch can be tested; the wizard's own line
// is `initialValues: carried.length ? carried : courses.map(...)`.
const preselect = (found, prevCourses, isPlaceholder) => {
  const prevDirs = isPlaceholder ? new Set() : new Set((prevCourses ?? []).map((c) => c.dir))
  const carried = found.filter((c) => prevDirs.has(c.dir)).map((c) => c.dir)
  return carried.length ? carried : found.map((c) => c.dir)
}

const FOUND = [{ dir: "classes/artdes" }, { dir: "classes/wos" }]
const SHIPPED = [{ dir: "classes/example-course" }]

test("first run pre-selects every course found, not the placeholder's fake one", () => {
  // The bug this replaces: the shipped config names "classes/example-course",
  // which matches nothing real, so the picker opened with every box empty. A
  // teacher pressing Enter — the natural way to say "yes, all of them" — saved
  // a site with zero courses, and only found out from `doctor` later.
  assert.deepEqual(preselect(FOUND, SHIPPED, true), ["classes/artdes", "classes/wos"])
})

test("re-running setup keeps the courses the teacher actually chose", () => {
  // The whole point of the pre-selection: a teacher who publishes one of two
  // courses must not have the other silently switched back on.
  assert.deepEqual(preselect(FOUND, [{ dir: "classes/wos" }], false), ["classes/wos"])
})

test("renamed course folders fall back to everything rather than nothing", () => {
  // Same empty-picker trap by another route: the old answer no longer matches
  // any real folder, so it cannot be carried forward.
  assert.deepEqual(preselect(FOUND, [{ dir: "classes/old-name" }], false), [
    "classes/artdes",
    "classes/wos",
  ])
})

test("setup.mjs uses this branch, so the tests above are not testing themselves", () => {
  const src = readFileSync(new URL("./setup.mjs", import.meta.url), "utf8")
  assert.match(src, /isPlaceholder \? new Set\(\)/, "the placeholder guard should be in setup.mjs")
  assert.match(
    src,
    /carried\.length \? carried :/,
    "the empty-carry fallback should be in setup.mjs",
  )
})
