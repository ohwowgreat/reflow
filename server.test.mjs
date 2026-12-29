// The app's endpoints, against a real server and a real vault in a temporary
// folder. What matters here is what the app does to a teacher's files.

import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { createServer } from "node:http"
import { existsSync } from "node:fs"
import { readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { makeSite, startApp } from "./test-support.mjs"

let s, app, model
const asked = []
const LESSON = "classes/bio/lesson-plans/bio-w01.md"
const pageUrl = (rel) => "/api/page?rel=" + encodeURIComponent(rel)
const onDisk = (rel) => readFile(join(s.wiki, rel), "utf8")

before(async () => {
  // Stands in for the AI provider: an OpenAI-compatible server on this machine.
  model = createServer(async (req, res) => {
    let raw = ""
    for await (const c of req) raw += c
    const { messages } = JSON.parse(raw)
    asked.push(JSON.stringify(messages))
    res.setHeader("content-type", "application/json")
    const content = "# Cells\n\nYou will draw a cell."
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }))
  })
  await new Promise((done) => model.listen(0, "127.0.0.1", done))
  s = await makeSite({
    config: {
      provider: {
        kind: "openai-compatible",
        baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
        model: "stand-in",
      },
    },
  })
  await s.page(LESSON, "# Cells\n\nStudents draw a cell.\n\n## Teacher notes\n\nSecret plan.\n", {
    live: false,
  })
  app = await startApp(s.site, { REFRAME_API_KEY: "not-a-real-key" })
})
after(async () => {
  await app?.stop()
  model?.close()
  if (s) await rm(s.root, { recursive: true, force: true, maxRetries: 10 })
})

test("saving over a page that changed on disk is refused, and loses neither text", async () => {
  const { data: opened } = await app.get(pageUrl(LESSON))
  const theirs = (await onDisk(LESSON)).replace("Students draw", "In pairs, students draw")
  await writeFile(join(s.wiki, LESSON), theirs)

  const mine = "# Cells\n\nMy version.\n"
  const refused = await app.post("/api/save", { rel: LESSON, body: mine, version: opened.version })
  assert.equal(refused.status, 409)
  assert.match(refused.data.error, /changed on disk/)
  assert.match(refused.data.current.body, /In pairs/)
  assert.equal(await onDisk(LESSON), theirs)

  // Having seen the other version, they may still choose their own.
  const version = refused.data.current.version
  assert.equal((await app.post("/api/save", { rel: LESSON, body: mine, version })).status, 200)
  assert.match(await onDisk(LESSON), /My version/)
  await writeFile(join(s.wiki, LESSON), theirs)
})

test("a save that does not say what it started from is refused", async () => {
  const before = await onDisk(LESSON)
  assert.equal((await app.post("/api/save", { rel: LESSON, body: "x" })).status, 400)
  assert.equal(await onDisk(LESSON), before)
})

test("publishing approves the text that was on the screen, not whatever is there now", async () => {
  const { data: opened } = await app.get(pageUrl(LESSON))
  const original = await onDisk(LESSON)
  await writeFile(join(s.wiki, LESSON), original.replace("a cell", "a cell nobody has read about"))
  const ask = { rel: LESSON, version: opened.version }
  assert.equal((await app.post("/api/approve", ask)).status, 409)
  assert.doesNotMatch(await onDisk(LESSON), /^publish:/m)

  await writeFile(join(s.wiki, LESSON), original)
  assert.equal((await app.post("/api/approve", ask)).status, 200)
  assert.match(await onDisk(LESSON), /^publish: public$/m)
  // Approval does not count as a change to the text, so an edit stays saveable.
  assert.equal((await app.post("/api/unapprove", ask)).status, 200)
  assert.equal(await onDisk(LESSON), original)
})

test("accented text survives a long save", async () => {
  const { data } = await app.get(pageUrl(LESSON))
  const original = await onDisk(LESSON)
  const body = "é中ü".repeat(200_000) + "\n"
  const saved = await app.post("/api/save", { rel: LESSON, body, version: data.version })
  assert.equal(saved.status, 200)
  assert.ok((await onDisk(LESSON)).endsWith(body))
  await writeFile(join(s.wiki, LESSON), original)
})

test("a page saved with Windows line endings is read, and written back the same way", async () => {
  const rel = "classes/bio/lesson-plans/windows.md"
  await writeFile(join(s.wiki, rel), "---\r\ntitle: W\r\n---\r\n# W\r\n\r\nHello.\r\n")
  const { data } = await app.get(pageUrl(rel))
  assert.equal(data.body, "# W\n\nHello.\n")
  await app.post("/api/save", { rel, body: "# W\n\nBye.\n", version: data.version })
  assert.equal(await onDisk(rel), "---\r\ntitle: W\r\n---\r\n# W\r\n\r\nBye.\r\n")
  await rm(join(s.wiki, rel))
})

test("mistakes are answered as mistakes, not as crashes", async () => {
  const cases = [
    [await app.get(pageUrl("../CLAUDE.md")), 400],
    [await app.get(pageUrl("classes/bio/no-such-page.md")), 404],
    [await app.get("/api/material?rel=bio/none.pdf"), 404],
    [await app.post("/api/courses", { name: "", code: "x" }), 400],
    [await app.post("/api/courses", { name: "Art", code: "Bad Code" }), 400],
    [await app.post("/api/courses", { name: "A | B", code: "ab" }), 400],
    [await app.post("/api/courses", { name: "Biology", code: "bio" }), 409],
    [await app.post("/api/courses/trash", { code: "none" }), 404],
    [await app.upload("../..", "x.txt", "x"), 400],
    [await app.upload("bio", ".hidden", "x"), 400],
  ]
  for (const [got, status] of cases) {
    assert.equal(got.status, status, JSON.stringify(got.data))
    assert.ok(got.data.error)
  }
  const garbled = await fetch(app.base + "/api/save", { method: "POST", body: "{" })
  assert.equal(garbled.status, 400)
})

test("a file bigger than the old limit uploads whole and leaves nothing behind", async () => {
  const data = Buffer.alloc(40 * 1024 * 1024, "recorded lesson ")
  const got = await app.upload("bio", "../lesson é.mp4", data)
  assert.deepEqual(got.data, { saved: "bio/lesson é.mp4", added: true })
  const dir = join(s.vaultRoot, "raw", "bio")
  assert.ok((await readFile(join(dir, "lesson é.mp4"))).equals(data))
  assert.equal((await app.upload("bio", "lesson é.mp4", data)).data.added, false)
  assert.equal((await app.upload("bio", "lesson é.mp4", "other")).status, 409)
  assert.equal((await stat(join(dir, "lesson é.mp4"))).size, data.length)
  assert.deepEqual(
    (await readdir(dir)).filter((f) => f.startsWith(".upload")),
    [],
  )
})

test("an upload cut off halfway never appears as a file", async () => {
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(100_000))
      setTimeout(() => c.error(new Error("the tab was closed")), 50)
    },
  })
  await assert.rejects(
    fetch(app.base + "/api/upload?course=bio&name=half.pdf", {
      method: "POST",
      body,
      duplex: "half",
    }),
  )
  await new Promise((r) => setTimeout(r, 200))
  const left = await readdir(join(s.vaultRoot, "raw", "bio"))
  assert.deepEqual(
    left.filter((f) => /half|upload/.test(f)),
    [],
  )
})

test("the student view never carries Teacher notes, and says they were there", async () => {
  const { data } = await app.get(pageUrl(LESSON))
  assert.match(data.plainHtml, /<h1>Cells<\/h1>/)
  assert.doesNotMatch(data.plainHtml, /Secret/)
  assert.equal(data.hasTeacherNotes, true)
  assert.equal(data.built, null)
})

test("previewing the student wording publishes nothing, and the build reuses it", async () => {
  const { data } = await app.get(pageUrl(LESSON))
  const before = await onDisk(LESSON)
  const ask = { rel: LESSON, version: data.version }
  const seen = await app.post("/api/preview", ask)
  assert.equal(seen.status, 200, JSON.stringify(seen.data))
  assert.match(seen.data.html, /You will draw a cell/)
  assert.deepEqual(seen.data.warnings, [])
  assert.equal(asked.length, 1)
  assert.doesNotMatch(asked[0], /Secret/)

  assert.equal(await onDisk(LESSON), before)
  assert.ok(!existsSync(join(s.site, "content")))
  // The build's own cache is committed and sent to the host. This page is
  // still private, so its wording must not be in there.
  assert.ok(!existsSync(join(s.site, "reframe-cache.json")))
  assert.match(await readFile(join(s.site, ".gitignore"), "utf8"), /^preview-cache\.json$/m)

  await app.post("/api/approve", ask)
  const build = await app.post("/api/build")
  assert.match(build.data, /EXIT:0/, build.data)
  assert.equal(asked.length, 1, "the build should not pay for the same rewrite again")
  const { data: live } = await app.get(pageUrl(LESSON))
  assert.match(live.built.html, /You will draw a cell/)
  assert.equal(live.built.stale, false)
})

test("a page with a wrong date is not sent to the model", async () => {
  const rel = "classes/bio/lesson-plans/dated.md"
  await s.page(rel, "# Trip\n\nMeet on Mon 2026-09-16.\n", { live: false })
  const { data } = await app.get(pageUrl(rel))
  const before = asked.length
  assert.equal((await app.post("/api/preview", { rel, version: data.version })).status, 400)
  assert.equal(asked.length, before)
  await rm(join(s.wiki, rel))
})

test("a page edited since the build says its student version is out of date", async () => {
  const later = new Date(Date.now() + 60_000)
  await utimes(join(s.wiki, LESSON), later, later)
  assert.equal((await app.get("/api/status")).data.needsBuild, true)
  const { data } = await app.get(pageUrl(LESSON))
  assert.equal(data.built.stale, true)
})

test("drafting a plan sends nothing until asked, and saves nothing until told", async (t) => {
  const sent = []
  const reply = (extra) =>
    `# Cells\n\n## At a glance\n\n| | |\n|---|---|\n| Dates | Wed 2026-09-16 |\n\n## Objectives\n\n1. Draw a cell${extra}\n\n## Teacher notes\n\n- Marmalade.`
  const model = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    sent.push(JSON.parse(body).messages[1].content)
    res.setHeader("content-type", "application/json")
    const content = reply(sent.length > 1 ? " and a wall" : "")
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }))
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
  await writeFile(join(s.vaultRoot, "raw", "bio", "syllabus.txt"), "Osmosis comes first.")
  const form = { dir: "classes/bio", kind: "lesson", style: "studio", first: "2026-09-16" }

  for (const sources of [["../wiki/index.md"], ["bio/../../wiki/index.md"], ["bio/gone.txt"]])
    assert.equal((await app.post("/api/draft/check", { ...form, sources })).status, 404)
  assert.equal((await app.post("/api/draft/check", form)).status, 400)
  assert.equal((await app.post("/api/draft", { checked: "made-up" })).status, 404)

  const check = await app.post("/api/draft/check", { ...form, sources: ["bio/syllabus.txt"] })
  assert.equal(check.status, 200)
  assert.match(check.data.to, /on this computer/)
  assert.deepEqual(check.data.files, [
    { rel: "bio/syllabus.txt", problem: null, words: 3, pictures: 0, pages: 0, remark: null },
  ])
  assert.equal(sent.length, 0)

  const draft = await app.post("/api/draft", { checked: check.data.checked })
  assert.equal(draft.status, 200)
  assert.match(sent[0], /Osmosis comes first/)
  assert.deepEqual(draft.data.problems, [])
  assert.doesNotMatch(draft.data.html, /Marmalade/)
  assert.match(draft.data.notesHtml, /Marmalade/)
  const file = join(s.wiki, draft.data.rel)
  await assert.rejects(readFile(file), { code: "ENOENT" })

  const changed = await app.post("/api/draft", { id: draft.data.id, changes: "Add the wall" })
  assert.match(sent[1], /Add the wall/)
  assert.match(changed.data.html, /and a wall/)

  const saved = await app.post("/api/draft/save", { id: changed.data.id })
  assert.equal(saved.status, 201)
  const text = await readFile(file, "utf8")
  assert.match(text, /and a wall/)
  assert.doesNotMatch(text, /^publish:/m)
  assert.equal((await app.post("/api/draft/save", { id: changed.data.id })).status, 404)
})

test("reading a file sends it once asked, and changes a page only when accepted", async (t) => {
  const row = "| A1 | <item name> | <Wed 2026-09-23 or TBC> | <format> | <weight> | |"
  const sent = []
  const model = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    sent.push(JSON.parse(body).messages[1].content)
    const content =
      "<note>\n# Syllabus\n\n## What it is\nA syllabus.\n</note>\n<changes>\n" +
      '<change page="classes/bio/assessments/bio-s1-assessments"><why>It names the test.</why>' +
      `<find>${row}</find><replace>${row.replace("<item name>", "Cell test")}</replace></change>\n</changes>`
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }))
  })
  await new Promise((ready) => model.listen(0, "127.0.0.1", ready))
  const baseUrl = `http://127.0.0.1:${model.address().port}/v1`
  const s = await makeSite({
    config: { provider: { kind: "openai-compatible", baseUrl, model: "x" } },
  })
  const app = await startApp(s.site)
  t.after(async () => {
    await app.stop()
    model.close()
    await rm(s.root, { recursive: true, force: true, maxRetries: 10 })
  })
  const register = join(s.wiki, "classes/bio/assessments/bio-s1-assessments.md")
  const rel = "bio/syllabus.txt"
  await writeFile(join(s.vaultRoot, "raw", rel), "Cell test in November.")
  await writeFile(join(s.vaultRoot, "raw", "bio", "bad.pdf"), "not a pdf")

  const ask = (sources) => app.post("/api/notes/check", { dir: "classes/bio", sources })
  assert.equal((await ask(["../wiki/index.md"])).status, 404)
  assert.equal((await ask([])).status, 400)
  const check = await ask([rel, "bio/bad.pdf"])
  assert.equal(check.data.problem, null)
  assert.match(check.data.files[1].problem, /could not be read/)
  assert.equal(sent.length, 0)

  const { checked } = check.data
  assert.equal((await app.post("/api/notes", { checked, rel: "bio/bad.pdf" })).status, 404)
  const read = await app.post("/api/notes", { checked, rel })
  assert.equal(read.status, 201)
  assert.equal(read.data.changes, 1)
  assert.equal(sent.length, 1)
  assert.equal((await app.post("/api/notes", { checked, rel })).status, 409)

  const { data: state } = await app.get("/api/state")
  assert.equal(state.materials.find((m) => m.rel === rel).note, read.data.rel)
  const [change] = state.changes
  assert.equal(change.fits, true)
  assert.match(await readFile(register, "utf8"), /\| A1 \| <item name>/)

  const { data: note } = await app.get(`/api/page?rel=${encodeURIComponent(read.data.rel)}`)
  const publish = { rel: read.data.rel, version: note.version }
  assert.equal((await app.post("/api/approve", publish)).status, 400)
  assert.equal((await app.post("/api/preview", publish)).status, 400)

  assert.equal((await app.post("/api/changes/accept", { id: change.id })).status, 200)
  assert.match(await readFile(register, "utf8"), /\| A1 \| Cell test \| </)
  assert.equal((await app.post("/api/changes/accept", { id: change.id })).status, 404)
  assert.deepEqual((await app.get("/api/state")).data.changes, [])
})

test("a photo is sent as a picture only once asked, and copied out only once", async (t) => {
  const sent = []
  const model = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    const user = JSON.parse(body).messages[1].content
    sent.push(user)
    res.setHeader("content-type", "application/json")
    const content = Array.isArray(user)
      ? "[page 1]\nQuiz on Wed 16 September 2026"
      : "<note>\n# Board photo\n\n## What it is\nA quiz date.\n</note><changes></changes>"
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }))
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
  const page = { create: { width: 90, height: 60, channels: 3, background: "#fff" } }
  await sharp(page)
    .jpeg()
    .toFile(join(s.vaultRoot, "raw", "bio", "board.jpg"))
  const form = { dir: "classes/bio", sources: ["bio/board.jpg"] }

  const check = await app.post("/api/notes/check", form)
  assert.deepEqual(check.data.files, [
    { rel: "bio/board.jpg", problem: null, words: 0, pictures: 1, pages: 1, remark: null },
  ])
  assert.equal(sent.length, 0)

  const read = await app.post("/api/notes", { checked: check.data.checked, rel: "bio/board.jpg" })
  assert.equal(read.status, 201)
  assert.equal(sent.length, 2)
  assert.match(sent[0][1].image_url.url, /^data:image\/jpeg;base64,/)
  assert.match(sent[1], /Quiz on Wed 16 September 2026/)
  assert.match(
    await readFile(join(s.wiki, read.data.rel), "utf8"),
    /Read from pictures of the pages/,
  )

  // From here on it is text: checking again finds words, and drafting takes it.
  assert.equal((await app.post("/api/notes/check", form)).data.files[0].pictures, 0)
  const draft = { ...form, kind: "lesson", style: "studio", first: "2026-09-16" }
  assert.equal((await app.post("/api/draft/check", draft)).data.files[0].problem, null)
  assert.equal(sent.length, 2)
})

test("a question looks only in files already read, and a kept answer stays private", async (t) => {
  const sent = []
  const model = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    const user = JSON.parse(body).messages[1].content
    sent.push(user)
    res.setHeader("content-type", "application/json")
    const content = user.includes("The question:")
      ? '<answer>\nOn Wed 16 September 2026 [1].\n</answer><sources><source n="1" path="raw/bio/syllabus.txt">Quiz on Wed 16 September</source></sources>'
      : "<note>\n# Syllabus\n\n## What it is\nA syllabus.\n</note><changes></changes>"
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }))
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
  const raw = join(s.vaultRoot, "raw", "bio")
  await writeFile(join(raw, "syllabus.txt"), "Quiz on Wed 16 September 2026.")
  await writeFile(join(raw, "class-list.txt"), "Marmalade Jones, grade C.")
  const options = async () => (await app.get("/api/ask/options?dir=classes/bio")).data
  assert.deepEqual((await options()).unread, ["bio/class-list.txt", "bio/syllabus.txt"])

  const form = { dir: "classes/bio", sources: ["bio/syllabus.txt"] }
  const { checked } = (await app.post("/api/notes/check", form)).data
  await app.post("/api/notes", { checked, rel: "bio/syllabus.txt" })
  sent.length = 0
  const ready = await options()
  assert.deepEqual([ready.files, ready.unread], [["bio/syllabus.txt"], ["bio/class-list.txt"]])
  assert.equal(sent.length, 0)

  assert.equal((await app.post("/api/ask", { dir: "../bio", question: "When?" })).status, 400)
  const ask = (more) =>
    app.post("/api/ask", { dir: "classes/bio", question: "When is it?", ...more })
  const got = await ask()
  assert.equal(got.status, 200)
  assert.equal(got.data.sources[0].found, true)
  assert.match(got.data.html, /16 September 2026 \[1\]/)
  assert.match(sent[0], /Quiz on Wed 16 September 2026/)
  assert.doesNotMatch(sent[0], /Marmalade/)
  assert.equal((await ask({ after: got.data.id })).status, 200)
  assert.match(sent[1], /earlier_in_this_conversation/)
  assert.equal((await ask({ dir: "all", after: got.data.id })).status, 404)

  // Two clicks save once, and there is no way to publish it.
  const [one, two] = await Promise.all(
    [1, 2].map(() => app.post("/api/ask/save", { id: got.data.id })),
  )
  assert.equal(one.status, 201)
  assert.equal(two.data.rel, one.data.rel)
  const { version } = (await app.get(`/api/page?rel=${one.data.rel}`)).data
  assert.equal((await app.post("/api/approve", { rel: one.data.rel, version })).status, 400)

  // Changed since it was read, so nobody has agreed to send what it says now.
  await writeFile(join(raw, "syllabus.txt"), "Marmalade again.")
  assert.deepEqual((await options()).files, [])
  sent.length = 0
  await ask()
  assert.doesNotMatch(sent.join(""), /Marmalade/)
})

test("checking a course sends nothing until asked, and an accepted fix settles it", async (t) => {
  const REG = "classes/bio/assessments/bio-s1-assessments"
  const sent = []
  const model = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    const user = JSON.parse(body).messages[1].content
    sent.push(user)
    res.setHeader("content-type", "application/json")
    const row = user.match(/^\| A1 \|.*$/m)?.[0]
    const content = user.includes(
      "Changes may be suggested to: classes/bio/assessments/bio-s1-assessments, classes",
    )
      ? `<finding kind="missing"><title>Quiz not in the register</title><why>The syllabus sets one.</why><quote path="raw/bio/syllabus.txt">Quiz on Wed 16 September</quote><change page="${REG}"><find>${row}</find><replace>| A1 | Quiz | Wed 2026-09-16 | TBC | TBC | |</replace></change></finding>
         <finding kind="missing"><title>Late work</title><why>No page says it.</why><quote path="raw/bio/syllabus.txt">Late work loses a mark</quote></finding>`
      : "<note>\n# Syllabus\n\n## What it is\nA syllabus.\n</note><changes></changes>"
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }))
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
  const dir = "classes/bio"
  const file = join(s.vaultRoot, "raw", "bio", "syllabus.txt")
  await writeFile(file, "Quiz on Wed 16 September 2026.\nLate work loses a mark a day.")
  assert.equal((await app.get(`/api/check?dir=${dir}`)).data.ready, false)
  assert.equal((await app.post("/api/check/prepare", { dir })).status, 400)
  assert.equal((await app.get("/api/check?dir=all")).status, 400)

  const note = (await app.post("/api/notes/check", { dir, sources: ["bio/syllabus.txt"] })).data
  await app.post("/api/notes", { checked: note.checked, rel: "bio/syllabus.txt" })
  sent.length = 0
  const ready = (await app.post("/api/check/prepare", { dir })).data
  assert.deepEqual(
    ready.files.map((f) => f.rel),
    ["bio/syllabus.txt"],
  )
  assert.equal(sent.length, 0)

  // Two clicks pay once.
  const both = await Promise.all(
    [1, 2].map(() => app.post("/api/check", { checked: ready.checked })),
  )
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 404])
  assert.equal(sent.length, 1)
  const now = async () => (await app.get(`/api/check?dir=${dir}`)).data
  const [quiz, late] = (await now()).findings
  const { changes } = (await app.get("/api/state")).data
  assert.deepEqual(
    changes.map((c) => [c.id, c.from, c.fits]),
    [[quiz.changeId, "bio/syllabus.txt", true]],
  )

  assert.equal((await app.post("/api/changes/accept", { id: quiz.changeId })).status, 200)
  assert.match(await readFile(join(s.wiki, `${REG}.md`), "utf8"), /\| A1 \| Quiz \| Wed 2026-09-16/)
  assert.deepEqual(
    (await now()).findings.map((f) => f.title),
    ["Late work"],
  )
  assert.equal((await app.post("/api/check/dismiss", { id: late.id })).status, 200)
  assert.equal((await app.post("/api/check/dismiss", { id: late.id })).status, 404)
  const after = await now()
  assert.deepEqual([after.findings, after.sorted, "settled" in after], [[], 2, false])
})
