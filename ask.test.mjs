// Tests for asking questions of the teacher's own files.
//
// What would let a teacher down: a source that does not say what it is said to,
// a file sent that they never agreed to send, Teacher notes leaving the vault,
// the one passage that matters being missed in a large class, and a saved answer
// about a test reaching students.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { answer, gather, locate, rank, saveAnswer, SEND } from "./ask.mjs"
import { loadConfig } from "./config.mjs"
import { loadCalendar } from "./date-check.mjs"
import { isPublished } from "./filter.mjs"
import { makeSite } from "./test-support.mjs"

const COURSE = "classes/bio/bio.md"

async function setUp(t, files) {
  const s = await makeSite()
  t.after(() => rm(s.root, { recursive: true, force: true, maxRetries: 10 }))
  const cfg = await loadConfig(s.configPath)
  const list = []
  for (const [rel, text] of Object.entries(files)) {
    const full = join(s.vaultRoot, "raw", rel)
    await mkdir(join(full, ".."), { recursive: true })
    await writeFile(full, text)
    list.push({ rel, full, note: null })
  }
  const material = await gather({ vault: s.wiki, files: list, pages: [COURSE] })
  const calendar = await loadCalendar(s.wiki, cfg.calendarPage)
  // Answers with each reply in turn, and keeps what was sent as plain text.
  const run = async (replies, question = "When is the quiz?", more = {}) => {
    const sent = []
    const call = async (system, user) => {
      sent.push(typeof user === "string" ? user : user.map((p) => p.text).join("\n\n"))
      const next = replies[Math.min(sent.length, replies.length) - 1]
      return { text: typeof next === "function" ? next(sent.at(-1)) : next }
    }
    const reply = await answer(material, question, { about: "Biology", calendar, call, ...more })
    return { sent, reply }
  }
  return { ...s, list, material, run }
}

const says = (body, ...sources) =>
  `<answer>\n${body}\n</answer>\n<sources>\n${sources
    .map(([n, path, quote]) => `<source n="${n}" path="${path}">${quote}</source>`)
    .join("\n")}\n</sources>`

test("a quote is found through tables, tags and line breaks, and only if it is there", () => {
  const piece = (label, text) => ({ label, text })
  const pieces = [
    piece("page 1", "Cells\nand “membranes” come first"),
    piece("page 2", "<td><p>Quiz 1</p></td><td><p>Wed 16 Sept</p></td><td>12.5%</td>"),
    piece("page 3", "| Lab | [[classes/bio/x|Goggles &amp; coats]] |"),
  ]
  const at = (quote) => locate(quote, pieces)
  assert.deepEqual(at('Cells and "membranes" come first'), { found: true, at: "page 1" })
  assert.deepEqual(at("Quiz 1 | Wed 16 Sept | 12.5%"), { found: true, at: "page 2" })
  assert.deepEqual(at("Lab … Goggles & coats"), { found: true, at: "page 3" })
  assert.deepEqual(at("come first Quiz 1"), { found: true, at: null }) // across two pages
  assert.equal(at("Quiz 1 | Wed 17 Sept").found, false)
  assert.equal(at("Quiz 1 Wed 16 Sept 2.5%").found, false)
  assert.equal(at("and").found, false) // proves nothing
  assert.equal(at("").found, false)
})

test("an answer comes back with sources that were checked, and nothing private is sent", async (t) => {
  const { wiki, list, run } = await setUp(t, {
    "bio/syllabus.txt": "Quiz on Wed 16 September 2026.",
  })
  await writeFile(
    join(wiki, COURSE),
    `${await readFile(join(wiki, COURSE), "utf8")}\n\n## Teacher notes\n\nMarmalade.\n`,
  )
  const material = await gather({ vault: wiki, files: list, pages: [COURSE] })
  assert.doesNotMatch(JSON.stringify(material.docs.map((d) => d.text)), /Marmalade/)

  const good = says("It is on Wed 16 September 2026 [1].", [
    1,
    "raw/bio/syllabus.txt",
    "Quiz on Wed 16 September 2026",
  ])
  const { sent, reply } = await run([good], "When is the quiz?", { now: new Date(2026, 8, 14, 21) })
  assert.equal(sent.length, 1)
  assert.match(sent[0], /Today is Monday 2026-09-14/)
  assert.deepEqual(reply.problems, [])
  assert.equal(reply.whole, true)
  assert.deepEqual(reply.sources, [
    {
      n: 1,
      kind: "file",
      rel: "bio/syllabus.txt",
      title: "syllabus.txt",
      quote: "Quiz on Wed 16 September 2026",
      found: true,
      at: null,
    },
  ])

  const next = await run([good], "And after that?", {
    earlier: [{ question: "When is the quiz?", body: "On Wednesday." }],
  })
  assert.match(next.sent[0], /Question: When is the quiz\?\nAnswer: On Wednesday\./)
})

test("what cannot be found is asked about once, then shown as not found", async (t) => {
  const { run } = await setUp(t, { "bio/syllabus.txt": "Quiz on Wed 16 September 2026." })
  const bad = says(
    "It is on 23 September [1] [2, 3]. See [[classes/bio/secret|the plan]].",
    [1, "raw/bio/syllabus.txt", "Quiz on Wed 23 September"],
    [2, "raw/bio/other.txt", "Quiz on Wed 16 September"],
    [9, "raw/bio/syllabus.txt", "Quiz on Wed 16 September"],
  )
  const { sent, reply } = await run([bad])
  assert.equal(sent.length, 2)
  assert.match(sent[1], /These words are not in syllabus\.txt: "Quiz on Wed 23 September"/)
  assert.deepEqual(
    reply.sources.map((s) => [s.n, s.found, s.rel]),
    [
      [1, false, "bio/syllabus.txt"],
      [2, false, null],
    ],
  )
  assert.match(reply.body, /\[2\]\[3\]\. See the plan\./)
  assert.match(reply.problems.join("\n"), /source \[3\] that it does not give/)
  assert.match(reply.problems.join("\n"), /09-23 is not in anything/)

  const fixed = says("On 16 September [1].", [
    1,
    "raw/bio/syllabus.txt",
    "Quiz on Wed 16 September",
  ])
  const second = await run([bad, fixed])
  assert.deepEqual(second.reply.problems, [])
  assert.equal(second.reply.sources[0].found, true)

  await assert.rejects(run(["I cannot say."]), /not a usable answer/)
  await assert.rejects(run([fixed], "  "), /Type a question/)
  await assert.rejects(run([fixed], "x".repeat(2001)), /under 2,000/)
})

test("a large class is searched, and the passage that matters is what goes", async (t) => {
  const filler = (n) => `Reading ${n}: ${"osmosis and diffusion across a membrane. ".repeat(30)}`
  const pages = Array.from({ length: 200 }, (_, i) => filler(i))
  pages[150] = "The assessment on cells is on Wed 16 September 2026."
  const { material, run } = await setUp(t, {
    "bio/book.txt": pages.map((p, i) => `[page ${i + 1}]\n${p}`).join("\n"),
    "bio/policy.txt": "Late work loses a mark a day.",
  })
  assert.ok(material.chars > SEND)
  const good = says("On Wed 16 September 2026 [1].", [
    1,
    "raw/bio/book.txt",
    "assessment on cells is on Wed 16 September 2026",
  ])
  const choosing = (list) => {
    assert.match(list, /\. book\.txt \(raw\/bio\/book\.txt\)/)
    return `<open>${list.match(/(\d+)\. policy\.txt/)[1]}, 99</open><words>test assessment exam</words>`
  }
  const { sent, reply } = await run([choosing, good])
  assert.equal(sent.length, 2)
  assert.ok(sent[0].length < 70_000 && sent[1].length < SEND * 1.1)
  assert.match(sent[1], /\[page 151\]\nThe assessment on cells/)
  assert.match(sent[1], /\[…\]/)
  assert.match(sent[1], /Late work loses a mark/)
  assert.equal(reply.whole, false)
  assert.equal(reply.sources[0].at, "page 151")

  // A choice that makes no sense still leaves the words of the question.
  const lost = await run(["no idea", good], "When is the assessment on cells?")
  assert.match(lost.sent[1], /The assessment on cells is on/)
})

test("words are matched across their endings", () => {
  const piece = (text) => ({ doc: { title: "" }, text })
  const pieces = ["Policies on late work", "Two quizzes", "Nothing here"].map(piece)
  assert.deepEqual(rank(pieces, "quiz"), [pieces[1]])
  assert.deepEqual(rank(pieces, "policy"), [pieces[0]])
  assert.deepEqual(rank(pieces, "photosynthesis"), [])
})

test("a saved answer is a private page that cannot be published", async (t) => {
  const { wiki, vaultRoot, run } = await setUp(t, {
    "bio/syllabus.txt": "Quiz on Wed 16 September 2026.",
  })
  const { reply } = await run([
    says("Wednesday [1].", [1, "raw/bio/syllabus.txt", "Quiz on Wed 16 September"]),
  ])
  const course = { dir: "classes/bio", name: "Biology", overview: "classes/bio/bio" }
  const save = () => saveAnswer({ vault: wiki, root: vaultRoot, course, reply })
  const saved = await save()
  assert.equal(saved.rel, "classes/bio/saved-answers/bio-answer-when-is-the-quiz.md")
  assert.deepEqual(saved.missed, [])
  const page = await readFile(join(wiki, saved.rel), "utf8")
  assert.match(page, /\*\*Question:\*\* When is the quiz\?/)
  assert.match(page, /- \[1\] `raw\/bio\/syllabus\.txt`: "Quiz on Wed 16 September"\n/)
  assert.equal(isPublished(saved.rel, "publish: public"), false)
  assert.match(await readFile(join(wiki, "log.md"), "utf8"), /query \| Answered: Biology answer/)
  assert.equal((await save()).rel, "classes/bio/saved-answers/bio-answer-when-is-the-quiz-2.md")
})
