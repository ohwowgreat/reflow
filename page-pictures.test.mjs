// A scan is read by showing a model pictures of it. These cover what a teacher
// would be let down by: paying twice, a page quietly missing, words made up by a
// model that never saw the picture, and a note that hides how it was made.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import sharp from "sharp"
import { loadConfig } from "./config.mjs"
import { prepareDraft, prepProblem } from "./plan-draft.mjs"
import { ProviderError } from "./providers.mjs"
import { composeNote, prepareReading, writeNote } from "./source-notes.mjs"
import { makeSite } from "./test-support.mjs"

const NOTE =
  "<note>\n# Quiz\n\n## What it is\nA quiz.\n\n## Dates\n- Wed 2026-09-16\n</note><changes></changes>"

async function setUp(t) {
  const s = await makeSite()
  t.after(() => rm(s.root, { recursive: true, force: true, maxRetries: 10 }))
  const cfg = await loadConfig(s.configPath)
  const rel = "bio/quiz.tiff"
  const full = join(s.vaultRoot, "raw", rel)
  await mkdir(join(full, ".."), { recursive: true })
  const page = { create: { width: 90, height: 60, channels: 3, background: "#fff" } }
  const save = (n) =>
    sharp(Array(n).fill(page), { join: { animated: true } })
      .tiff()
      .toBuffer()
      .then((b) => writeFile(full, b))
  await save(6)
  const scans = join(s.site, "scan-text")
  const sources = [{ rel, full }]
  const at = { cfg, vault: s.wiki, scans, sources }
  const prepare = () => prepareReading({ ...at, dir: "classes/bio" })
  // Answers like a model: copies the pages it is shown, then writes the note.
  const run = async (prep, copy = (n) => `[page ${n}]\nPage ${n}: Wed 16 September 2026`) => {
    const asked = []
    const call = async (_, user) => {
      if (typeof user === "string") return { text: NOTE }
      const wanted = user
        .filter((p) => /^\[page \d+\]$/.test(p.text))
        .map((p) => +p.text.match(/\d+/)[0])
      assert.equal(user.filter((p) => p.jpeg).length, wanted.length)
      asked.push(...wanted)
      return { text: wanted.map(copy).filter(Boolean).join("\n\n") }
    }
    const reply = await writeNote(prep, prep.files[0], { call, scans }).catch((err) => err)
    return { asked: asked.sort((a, b) => a - b), reply }
  }
  return { ...s, at, save, prepare, run }
}

test("each page is copied out once, then the file is text like any other", async (t) => {
  const { at, prepare, run } = await setUp(t)
  const prep = await prepare()
  assert.deepEqual(prep.files[0].pictures, [1, 2, 3, 4, 5, 6])
  const draft = () =>
    prepareDraft({ ...at, root: at.vault, input: { dir: "classes/bio", kind: "lesson" } })
  assert.match(prepProblem(await draft()), /cannot be read/)

  const { asked, reply } = await run(prep)
  assert.deepEqual(asked, [1, 2, 3, 4, 5, 6])
  assert.deepEqual(reply.problems, []) // the date was on the page, so it is not invented
  assert.match(composeNote(prep, prep.files[0], reply).text, /> Read from pictures of the pages/)

  const again = await prepare()
  assert.equal(again.files[0].pictures, undefined)
  assert.match(again.files[0].text, /\[page 6\]\nPage 6: Wed 16 September 2026$/)
  assert.deepEqual((await run(again)).asked, [])
  assert.match((await draft()).prompt, /Page 3: Wed/)
})

test("a page passed over is asked for again, and never quietly missing", async (t) => {
  const { prepare, run } = await setUp(t)
  let skipped = 0
  const once = await run(await prepare(), (n) => (n === 2 && !skipped++ ? "" : `[page ${n}]\nx`))
  assert.deepEqual(once.asked, [1, 2, 2, 3, 4, 5, 6])
  assert.equal(once.reply.title, "Quiz")
})

test("after a failure only what is left is paid for", async (t) => {
  const { prepare, run } = await setUp(t)
  const first = await run(await prepare(), (n) => (n === 5 ? "" : `[page ${n}]\nx`))
  assert.match(first.reply.message, /left out page 5/)
  const prep = await prepare()
  assert.deepEqual(prep.files[0].pictures, [5])
  assert.deepEqual((await run(prep)).asked, [5])
})

test("a model that cannot see says so instead of inventing", async (t) => {
  const { prepare, run } = await setUp(t)
  const blind = await run(await prepare(), (n) => `[page ${n}]\nNO PICTURE`)
  assert.match(blind.reply.message, /cannot look at pictures/)
  const refused = await run(await prepare(), () => {
    throw new ProviderError("http://x returned HTTP 400: bad content")
  })
  assert.match(refused.reply.message, /may not be able to look at pictures/)
  assert.equal((await prepare()).files[0].pictures.length, 6)
})

test("a file swapped after the check is not sent", async (t) => {
  const { prepare, run, save } = await setUp(t)
  const prep = await prepare()
  await save(3)
  const { asked, reply } = await run(prep)
  assert.deepEqual(asked, [])
  assert.match(reply.message, /has changed since/)
})
