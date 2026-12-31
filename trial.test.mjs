// The made-up course is only a fair test if its answer key is right: every
// planted passage has to be there for the AI to find, and nothing else may be
// wrong by accident.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { locate } from "./ask.mjs"
import { checkPageDates, loadCalendar } from "./date-check.mjs"
import { setUp } from "./first-run.mjs"
import { sourceText } from "./source-text.mjs"
import { tempDir } from "./test-support.mjs"

const FILES = join(import.meta.dirname, "trial", "files")
const key = JSON.parse(await readFile(join(FILES, "..", "answers.json"), "utf8"))
const names = (await readdir(FILES, { recursive: true })).filter((f) => /\.\w+$/.test(f))
const read = new Map()
for (const name of names) read.set(name.replaceAll("\\", "/"), await sourceText(join(FILES, name)))
const wordsOf = (name) => {
  const got = read.get(name)
  assert.ok(got, `${name} is not among the files`)
  return got.text ?? got.pages.join("\n")
}

test("every planted passage is in its file, and the photo needs copying out", () => {
  for (const { id, quotes, photo } of key.planted) {
    for (const [name, quote] of quotes)
      assert.ok(locate(quote, [{ label: null, text: wordsOf(name) }]).found, `${id}: "${quote}"`)
    if (photo) assert.deepEqual(read.get(photo[0]).pictures, [1])
  }
  for (const name of key.draft.from) wordsOf(name)
})

test("its own setup works, and no date is wrong but the one that is meant to be", async (t) => {
  const root = await tempDir()
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }))
  const { folder } = await setUp(
    { ...key.setup, folder: join(root, "Courses") },
    join(root, "config.json"),
  )
  const calendar = await loadCalendar(join(folder, "wiki"), "shared/academic-calendar.md")
  const wrong = [...read.keys()]
    .filter((name) => !name.startsWith("prior-plans/"))
    .flatMap((name) => checkPageDates(name, wordsOf(name), calendar))
  assert.equal(wrong.length, 1, wrong.join("\n"))
  assert.match(wrong[0], /Ecology project brief.*May/s)
})
