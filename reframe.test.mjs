// Tests for what happens to a page's dates once the model has had it.
//
// The date lint runs before the rewrite. These assert the other half: that a
// date the model changed never reaches students, and that ordinary respelling
// is not mistaken for a change.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { rewriteDateProblems } from "./date-check.mjs"
import { reframeAll } from "./reframe.mjs"

const cal = { termStart: "2026-09-01", termEnd: "2026-12-18", holidays: [] }
const problems = (source, output) => rewriteDateProblems(source, output, cal)

test("rewrite dates: a changed or invented date is caught, however it is written", () => {
  for (const output of [
    "Due Thu 2026-09-17.",
    "Due 09-17.",
    "Due September 17.",
    "Due Thursday, September 17th, 2026.",
    "Due 17 Sept.",
    "Due on the 17th of September.",
    "Due 2025-09-10.",
    "Due September 10, 2025.",
  ])
    assert.equal(problems("Due Thu 2026-09-10.", output).length, 1, output)
})

test("rewrite dates: a weekday the source does not give must be the right one", () => {
  assert.deepEqual(problems("Due 2026-09-10.", "Due Thursday, September 10."), [])
  assert.match(problems("Due 2026-09-10.", "Due Friday, September 10.")[0], /is a Thu, not a Fri/)
  // Copied faithfully from a page published with DATECHECK=warn: not news.
  assert.deepEqual(problems("Due Fri 2026-09-10.", "Due Fri 2026-09-10."), [])
})

test("rewrite dates: respelling a date is not changing it", () => {
  for (const [source, output] of [
    ["Wed 2026-09-09", "Wednesday, September 9"],
    ["Wed 2026-09-09", "9 September 2026"],
    ["Wed 09-09", "- **Wed 2026-09-09.** You draw."],
    ["Sept 8-10", "September 8 to September 10"],
    ["8, 10 and 12 September", "Sep 8, Sep 10, Sep 12"],
    ["Sessions 9/15 and 9/17", "Sep 15 and Sep 17"],
    ["Read pp. 10–12", "Read pp. 10-12"],
    ["2026-10-01..2026-10-07", "October 1 to October 7"],
    ["Picasso, born 25 October 1881", "Picasso was born on October 25, 1881."],
    ["> On 14 July 1789", "It began on July 14, 1789."],
    ["Warm up for 10 to 15 minutes.", "Warm up for 10-15 minutes."],
    ["No dates.", "Work for 10 minutes. You may 2 or 3 times. Semester 2026."],
  ])
    assert.deepEqual(problems(source, output), [], `${source} → ${output}`)
})

// ── Through the reframe stage ───────────────────────────────────────────────

const SOURCE = "# L\n\nDue Thu 2026-09-10.\n"
const provider = { kind: "anthropic", model: "test" }
async function run(call, cache, opts) {
  const cachePath = join(await mkdtemp(join(tmpdir(), "reframe-")), "cache.json")
  if (cache) await writeFile(cachePath, JSON.stringify(cache))
  const page = { rel: "classes/a/a.md", body: SOURCE }
  const log = []
  const calls = []
  const stats = await reframeAll([page], {
    cachePath,
    provider,
    calendar: cal,
    ...opts,
    log: (l) => log.push(l),
    call: async (rel, body, fixNote) => {
      calls.push(fixNote)
      return call(calls.length)
    },
  })
  return { page, stats, calls, log: log.join("\n"), cache: JSON.parse(await readFile(cachePath)) }
}

test("reframe: a date changed twice falls back to the checked page, loudly", async () => {
  const r = await run(() => "# L\n\nIt is due Thu 2026-09-17.\n")
  assert.equal(r.calls.length, 2)
  assert.match(r.calls[1].join(), /09-17/, "the retry is told what was wrong")
  assert.equal(r.page.body, SOURCE)
  assert.equal(r.stats.kept, 1)
  assert.match(r.log, /⚠/, "⚠ is what stops the daily publish")
  assert.deepEqual(r.cache.pages, {}, "a bad rewrite is never cached")
})

test("reframe: a date fixed on the retry publishes the rewrite", async () => {
  const good = "# L\n\nIt is due Thu 2026-09-10.\n"
  const r = await run((n) => (n === 1 ? good.replace("10.", "17.") : good))
  assert.equal(r.page.body, good)
  assert.equal(r.stats.kept, 0)
  assert.doesNotMatch(r.log, /⚠/)
})

test("reframe: a cached rewrite with a wrong date is redone, a sound one is reused", async () => {
  const good = "# L\n\nIt is due Thu 2026-09-10.\n"
  const { cache } = await run(() => good)
  assert.equal((await run(() => assert.fail("should not call"), cache)).stats.cached, 1)
  cache.pages["classes/a/a.md"].body = good.replace("09-10", "09-11")
  const r = await run(() => good, cache)
  assert.equal(r.calls.length, 1)
  assert.equal(r.page.body, good)
})

test("reframe: an allowed phrase lets the page be cached, so it is not paid for again", async () => {
  const good = "# L\n\nTBC is an infection. Due Thu 2026-09-10.\n"
  const flagged = await run(() => good)
  assert.equal(flagged.calls.length, 2)
  assert.match(flagged.log, /⚠[^]*"TBC"[^]*allowPhrases/, "the warning says how to exempt it")
  assert.deepEqual(flagged.cache.pages, {})
  const allowed = await run(() => good, undefined, { allowPhrases: ["TBC"] })
  assert.equal(allowed.calls.length, 1)
  assert.doesNotMatch(allowed.log, /⚠/)
  assert.equal(allowed.cache.pages["classes/a/a.md"].body, good)
})
