// Tests for changing in the app what setup asked: above all the dates every
// other date is checked against, which live in a page the teacher also edits.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join } from "node:path"
import { readDates, readDatesPage, saveDates } from "./calendar-page.mjs"
import { parseCalendar } from "./date-check.mjs"
import { makeSite, startApp } from "./test-support.mjs"

const NEXT = {
  termName: "Spring 2027",
  termStart: "2027-01-11",
  termEnd: "2027-06-18",
  holidays: [
    { label: "Trip: museum", from: "2027-05-07", to: "" },
    { label: "Spring break", from: "2027-03-29", to: "2027-04-02" },
    { label: "", from: "", to: "" },
  ],
}

async function calendar(t) {
  const s = await makeSite()
  t.after(() => rm(s.root, { recursive: true, force: true, maxRetries: 10 }))
  const file = join(s.wiki, "shared", "academic-calendar.md")
  return { file, text: () => readFile(file, "utf8") }
}

test("new dates reach both the check and the page people read", async (t) => {
  const { file, text } = await calendar(t)
  const before = await text()
  const { version, ...was } = await readDatesPage(file)
  assert.deepEqual([was.termName, was.termStart], ["Fall 2026", "2026-09-01"])
  assert.deepEqual(await saveDates(file, NEXT, version), { missed: [] })
  const now = await text()
  assert.deepEqual(parseCalendar(now), {
    termStart: "2027-01-11",
    termEnd: "2027-06-18",
    holidays: [
      { from: "2027-03-29", to: "2027-04-02", label: "Spring break" },
      { from: "2027-05-07", to: "2027-05-07", label: "Trip: museum" },
    ],
  })
  assert.match(now, /for Sample School, Spring 2027\./)
  assert.match(
    now,
    /\| Term \| Spring 2027 \|\n\| First day \| 2027-01-11 \|\n\| Last day \| 2027-06-18 \|/,
  )
  assert.match(
    now,
    /\| Spring break \| 2027-03-29 \.\. 2027-04-02 \|\n\| Trip: museum \| 2027-05-07 \|/,
  )
  assert.doesNotMatch(now, /2026-(?:09-01|12-18|10-)|Fall break/)
  // Everything the form does not hold is as it was.
  const rest = (s) => s.slice(s.indexOf("## Bell schedule"))
  assert.equal(rest(now), rest(before))

  // Holidays taken away, and dates not announced yet, are written as such.
  const none = { termName: "", termStart: "", termEnd: "", holidays: [] }
  await saveDates(file, none, (await readDatesPage(file)).version)
  assert.deepEqual(parseCalendar(await text()), { termStart: null, termEnd: null, holidays: [] })
  assert.match(await text(), /\| Term \| Spring 2027 \|\n\| First day \| TBC \|/)
  await saveDates(file, NEXT, (await readDatesPage(file)).version)
  assert.equal(await text(), now)
})

test("a rearranged page keeps its shape, and one that cannot be read safely is left alone", async (t) => {
  const { file } = await calendar(t)
  const mine = "---\r\ntitle: Dates\r\nterm_start: TBC\r\n---\r\nTerm starts in January.\r\n"
  await writeFile(file, mine)
  const { version } = await readDatesPage(file)
  const { missed } = await saveDates(file, NEXT, version)
  assert.equal(missed.length, 4)
  const now = await readFile(file, "utf8")
  assert.equal(parseCalendar(now).termEnd, "2027-06-18")
  assert.ok(now.endsWith("---\r\nTerm starts in January.\r\n"))
  assert.doesNotMatch(now, /[^\r]\n/)
  await assert.rejects(saveDates(file, NEXT, version), /changed after this was opened/)

  for (const holidays of ["holidays: [2026-10-05]", "holidays:\n  - 5 October"]) {
    const odd = `---\nterm_start: 2026-09-01\n${holidays}\n---\nx\n`
    await writeFile(file, odd)
    await assert.rejects(
      saveDates(file, NEXT, (await readDatesPage(file)).version),
      /cannot change safely/,
    )
    assert.equal(await readFile(file, "utf8"), odd)
  }
})

test("dates that cannot be right are questioned, not saved", () => {
  const wrong = [
    [{ termStart: "2027-06-01", termEnd: "2027-01-01" }, /before the first/],
    [{ holidays: [{ label: "Break", from: "" }] }, /Break needs its first day/],
    [{ holidays: [{ label: "Break", from: "2027-03-05", to: "2027-03-01" }] }, /ends before/],
    [{ holidays: [{ label: "A | B", from: "2027-03-05" }] }, /Leave out/],
  ]
  for (const [input, says] of wrong) assert.throws(() => readDates(input), says)
})

test("the site's name and the key are changed in place", async (t) => {
  const asked = []
  const model = createServer((req, res) => {
    asked.push(req.headers.authorization)
    res.writeHead(req.headers.authorization === "Bearer good" ? 200 : 401).end("{}")
  })
  await new Promise((ready) => model.listen(0, "127.0.0.1", ready))
  const s = await makeSite({
    config: {
      provider: {
        kind: "openai-compatible",
        baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
        model: "x",
      },
    },
  })
  const app = await startApp(s.site)
  t.after(async () => {
    await app.stop()
    model.close()
    await rm(s.root, { recursive: true, force: true, maxRetries: 10 })
  })
  const bad = await app.post("/api/settings/key", { key: "bad" })
  assert.deepEqual([bad.status, bad.data.error], [400, "The server does not accept that key."])
  assert.equal((await app.post("/api/settings/key", { key: "good" })).data.where, ".env")
  assert.match(await readFile(join(s.site, ".env"), "utf8"), /=good\n/)

  const site = { title: "New name", address: "https://mine.example.org/", spelling: "UK" }
  assert.equal((await app.post("/api/settings/site", site)).status, 200)
  assert.equal((await app.post("/api/settings/site", { ...site, title: "" })).status, 400)
  assert.equal((await app.post("/api/settings/site", { ...site, address: "a b" })).status, 400)
  const saved = JSON.parse(await readFile(s.configPath, "utf8"))
  assert.deepEqual(saved.site, {
    title: "New name",
    baseUrl: "mine.example.org",
    password: true,
    spelling: "UK",
  })
  assert.equal((await app.get("/api/state")).data.site.title, "New name")
  const now = (await app.get("/api/settings")).data
  assert.equal(now.ai.key.has, true)
  assert.doesNotMatch(JSON.stringify(now), /good/)
})
