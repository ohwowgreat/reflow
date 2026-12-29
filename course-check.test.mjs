// Tests for checking a course against itself.
//
// A list with false alarms in it stops being read. So: nothing shown without
// words that are really there, nothing raised again once waved off, nothing left
// up once it has been put right, and one bad reply not losing a good one.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brokenLinks, checkStore, prepareCheck, runCheck, stillStands } from "./course-check.mjs"

const calendar = { termStart: "2026-09-01", termEnd: "2026-12-18", holidays: [] }
const REG = "classes/bio/assessments/reg.md"

// Material as gather() gives it, a piece per line.
function doc(kind, rel, text) {
  const d = { kind, rel, path: kind === "file" ? `raw/${rel}` : rel.replace(/\.md$/, "") }
  Object.assign(d, { title: rel.split("/").pop(), text, facts: text })
  d.pieces = text.split("\n").map((line, i) => ({ doc: d, i, label: null, text: line }))
  return d
}
const register = () =>
  doc("page", REG, "Quiz 1 is on Wed 2026-09-16.\nEssay: <weight>, see the plan")
const syllabus = () =>
  doc("file", "bio/syllabus.txt", "Quiz 1 falls on Wed 2026-09-23.\nThe essay is worth 20%.")
const prepare = (docs) => prepareCheck({ docs, core: [REG], targets: [REG] })

const finding = (kind, title, quotes, change = "") =>
  `<finding kind="${kind}">\n<title>${title}</title>\n<why>They differ.</why>\n${quotes
    .map(([path, words]) => `<quote path="${path}">${words}</quote>`)
    .join("\n")}\n${change}</finding>`
const PAGE = REG.replace(/\.md$/, "")
const twoDates = finding(
  "conflict",
  "Two dates for quiz 1",
  [
    [PAGE, "Quiz 1 is on Wed 2026-09-16"],
    ["raw/bio/syllabus.txt", "Quiz 1 falls on Wed 2026-09-23"],
  ],
  `<change page="${PAGE}"><find>Quiz 1 is on Wed 2026-09-16.</find><replace>Quiz 1 is on Wed 2026-09-23.</replace></change>`,
)

async function run(prep, replies, more = {}) {
  const sent = []
  const call = async (_, user) => {
    sent.push(user.map((p) => p.text).join("\n\n"))
    const next = replies[Math.min(sent.length, replies.length) - 1]
    if (next instanceof Error) throw next
    return { text: next }
  }
  return { sent, ...(await runCheck(prep, { about: "Biology", calendar, call, ...more })) }
}

test("a finding stands on words that are there, and brings a fix that fits the page", async () => {
  const essay = finding("blank", "Essay weight", [
    [PAGE, "Essay: <weight>, see the plan"],
    ["raw/bio/syllabus.txt", "The essay is worth 20%"],
  ])
  const { sent, findings, dropped } = await run(prepare([register(), syllabus()]), [
    `${twoDates}\n${essay}`,
  ])
  assert.equal(sent.length, 1)
  assert.equal(dropped, 0)
  assert.deepEqual(
    findings.map((f) => [f.title, f.kind, f.quotes.length, f.problems]),
    [
      ["Two dates for quiz 1", "conflict", 2, []],
      ["Essay weight", "blank", 2, []],
    ],
  )
  const { rel, before, after } = findings[0].change
  assert.deepEqual(
    [rel, before, after],
    [REG, "Quiz 1 is on Wed 2026-09-16.", "Quiz 1 is on Wed 2026-09-23."],
  )
  assert.equal(findings[1].change, null)
})

test("a finding whose words are not there is asked about once, then left out", async () => {
  const invented = finding("conflict", "Two weights", [
    [PAGE, "The essay is worth 30%"],
    ["raw/bio/syllabus.txt", "The essay is worth 20%"],
  ])
  const example = finding("conflict", "Odd one", [[PAGE, "Quiz 1 is on Wed 2026-09-16"]])
  const got = await run(prepare([register(), syllabus()]), [
    `${invented}${twoDates}${example}`,
    invented,
  ])
  assert.equal(got.sent.length, 2)
  assert.match(got.sent[1], /"The essay is worth 30%" is not in classes\/bio/)
  assert.doesNotMatch(got.sent[1].split("You reported these")[1], /Two dates for quiz 1/)
  assert.deepEqual(
    got.findings.map((f) => f.title),
    ["Two dates for quiz 1"],
  )
  assert.equal(got.dropped, 1)
})

test("what was waved off is not raised again, and finding nothing is an answer", async () => {
  const prep = prepare([register(), syllabus()])
  const { findings } = await run(prep, [twoDates])
  const again = await run(prep, [twoDates], { settled: findings })
  assert.match(again.sent[0], /already_settled[\s\S]*Two dates for quiz 1/)
  assert.deepEqual(again.findings, [])
  assert.deepEqual((await run(prep, ["NOTHING FOUND"])).findings, [])
  await assert.rejects(run(prep, ["Looks fine to me!"]), /not a usable answer/)
})

test("a large course goes in parts, each with the pages that matter, and keeps what it can", async () => {
  const long = (n) =>
    doc("file", `bio/book${n}.txt`, `${"cells and membranes ".repeat(60)}\n`.repeat(200).trim())
  const old = doc("file", "bio/prior-plans/2024.txt", "Quiz 1 was on 2024-09-18.")
  const prep = prepare([register(), syllabus(), long(1), long(2), old])
  assert.equal(prep.prior, 1)
  assert.ok(prep.batches.length > 1)
  assert.ok(prep.chars.every((n) => n < 320_000))
  const sentPieces = new Set(prep.batches.flatMap((b) => [...b.always, ...b.rest]))
  assert.equal(
    sentPieces.size,
    prep.docs.reduce((n, d) => n + d.pieces.length, 0),
  )

  const got = await run(prep, [twoDates, new Error("x")]).catch((e) => e)
  assert.equal(got.message, "x") // a bug is not a failed request, and is not hidden
  const { ProviderError } = await import("./providers.mjs")
  const partly = await run(prep, [twoDates, new ProviderError("no connection")])
  assert.ok(partly.sent.every((s) => s.includes("Quiz 1 is on Wed 2026-09-16")))
  assert.deepEqual([partly.findings.length, partly.failed], [1, prep.batches.length - 1])
  await assert.rejects(run(prep, [new ProviderError("no connection")]), /no connection/)
})

test("a finding goes once its page has been put right, or it was accepted or waved off", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "check-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { findings } = await run(prepare([register(), syllabus()]), [twoDates])
  assert.equal(stillStands(findings[0], [register(), syllabus()]), true)
  assert.equal(stillStands(findings[0], [doc("page", REG, "Quiz 1: 23rd"), syllabus()]), false)
  assert.equal(stillStands(findings[0], [register()]), false)

  const store = checkStore(join(dir, "checks.json"))
  assert.deepEqual((await store.get("classes/bio")).findings, [])
  const two = findings.concat({ ...findings[0], title: "Another", changeId: "c1" })
  await store.save("classes/bio", { findings: two, total: 2 })
  const [first] = (await store.get("classes/bio")).findings
  await Promise.all([store.dismiss(first.id), store.fixed("c1")])
  assert.equal(await store.dismiss(first.id), null)
  const now = await store.get("classes/bio")
  assert.deepEqual(now.findings, [])
  assert.deepEqual(
    now.settled.map((s) => s.title),
    ["Two dates for quiz 1"],
  )
  await store.save("classes/bio", { findings: [], total: 0 })
  assert.equal((await store.get("classes/bio")).settled.length, 1)
})

test("links to pages that do not exist are found, and only those", () => {
  const text =
    "[[classes/bio/bio|Bio]] [[Bio]] [[shared/calendar#Dates]] [[classes/bio/gone|x]] [[classes/bio/gone]] ![[cell.png]] [[raw/bio/x]]"
  assert.deepEqual(
    brokenLinks([{ rel: "a.md", title: "A", text }], ["classes/bio/bio.md", "shared/calendar.md"]),
    [{ rel: "a.md", title: "A", text: 'Links to "classes/bio/gone", which does not exist.' }],
  )
})
