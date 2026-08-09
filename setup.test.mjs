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
