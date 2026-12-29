// Reading a file is the one feature that proposes edits to pages the teacher
// wrote. These hold it to that word: proposes. A suggestion is exact or it is
// dropped, it cannot see or reach Teacher notes, and nothing here can publish.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { loadConfig } from "./config.mjs"
import { isPublished } from "./filter.mjs"
import { prepareDraft } from "./plan-draft.mjs"
import { ProviderError } from "./providers.mjs"
import {
  applyChange,
  changeStore,
  prepareReading,
  readFiles,
  readNote,
  saveNote,
  stillFits,
  writeNote,
} from "./source-notes.mjs"
import { makeSite } from "./test-support.mjs"

const REGISTER = "classes/bio/assessments/bio-s1-assessments"
const A1 = "| A1 | <item name> | <Wed 2026-09-23 or TBC> | <format> | <weight> | |"
const NEW_A1 = "| A1 | Microscope practical | Tue 2026-11-03 | TBC | 20% | |"

const change = (find, replace, page = REGISTER) =>
  `<change page="${page}">\n<why>The syllabus gives the date.</why>\n<find>${find}</find>\n<replace>${replace}</replace>\n</change>`
const answer = (changes = "", note = "- Practical: Tue 2026-11-03") =>
  `<note>\n# Syllabus\n\n## What it is\nA syllabus.\n\n## Dates\n${note}\n</note>\n<changes>\n${changes}\n</changes>`

async function setUp(t, { rel = "bio/syllabus.txt", dir = "classes/bio" } = {}) {
  const s = await makeSite()
  t.after(() => rm(s.root, { recursive: true, force: true, maxRetries: 10 }))
  const cfg = await loadConfig(s.configPath)
  const raw = join(s.vaultRoot, "raw")
  await mkdir(join(raw, rel, ".."), { recursive: true })
  await writeFile(join(raw, rel), "Cells first. Practical on Tuesday 3 November 2026. Worth 20%.")
  const at = { cfg, vault: s.wiki, root: s.vaultRoot }
  const prepare = () => prepareReading({ ...at, dir, sources: [{ rel, full: join(raw, rel) }] })
  return { ...s, at, raw, rel, prepare }
}

test("a good answer becomes a note and exact changes", async (t) => {
  const { prepare } = await setUp(t)
  const prep = await prepare()
  // Part of a row is enough to find it; the teacher is shown the whole row.
  const got = readNote(
    answer(
      change(
        "<item name> | <Wed 2026-09-23 or TBC> | <format> | <weight>",
        "Microscope practical | Tue 2026-11-03 | TBC | 20%",
      ),
    ),
    prep,
    prep.files[0],
  )
  assert.equal(got.title, "Syllabus")
  assert.deepEqual([got.usable, got.problems, got.rejected], [true, [], []])
  assert.equal(got.changes[0].before, A1)
  assert.equal(got.changes[0].after, NEW_A1)
  assert.deepEqual(got.changes[0].problems, [])
})

test("a change that is not exact, or reaches too far, is dropped", async (t) => {
  const { prepare } = await setUp(t)
  const prep = await prepare()
  const read = (c) => readNote(answer(c), prep, prep.files[0])
  const dropped = (c, why) => {
    const got = read(c)
    assert.equal(got.changes.length, 0, c)
    assert.match(got.rejected.join(), why)
  }
  dropped(change("| A1 | Not there |", "x"), /exactly once/)
  dropped(change("Attainment", "x"), /exactly once/)
  dropped(change("", "x"), /exactly once/)
  dropped(change(A1, ""), /only removes/)
  dropped(change(A1, A1), /changes nothing/)
  dropped(change(A1, `${A1}\n\n## Teacher notes\n\nx`), /Teacher notes/)
  dropped(change("# Academic Calendar", "x", "shared/academic-calendar"), /not a page/)
  dropped(change("x", "y", "../../CLAUDE"), /not a page/)

  const invented = read(change(A1, NEW_A1.replace("11-03", "11-10")))
  assert.match(invented.changes[0].problems.join(), /2026-11-10 is not in anything/)
  // The template's own example date is not something the teacher said.
  const example = read(change(A1, NEW_A1.replace("Tue 2026-11-03", "Wed 2026-09-23")))
  assert.match(example.changes[0].problems.join(), /2026-09-23 is not in anything/)
  const partly = read(change("<item name>", "Practical"))
  assert.deepEqual(partly.changes[0].problems, [])
  const holiday = read(change(A1, NEW_A1.replace("Tue 2026-11-03", "Mon 2026-10-05")))
  assert.match(holiday.changes[0].problems.join(), /Fall break/)
  const linked = read(change(A1, NEW_A1.replace("Microscope", "[[secret/page\\|Microscope]]")))
  assert.equal(linked.changes[0].after, NEW_A1)
  assert.equal(read(Array(9).fill(change(A1, NEW_A1)).join("\n")).changes.length, 1)
})

test("Teacher notes are neither sent nor searched", async (t) => {
  const { prepare, wiki, at } = await setUp(t)
  const file = join(wiki, `${REGISTER}.md`)
  await writeFile(file, (await readFile(file, "utf8")) + "\n## Teacher notes\n\nTangerine.\n")
  const prep = await prepare()
  const sent = []
  const call = async (system, user) => {
    sent.push(user)
    return { text: answer(sent.length === 1 ? change("Tangerine.", "Lemon.") : "") }
  }
  const got = await writeNote(prep, prep.files[0], { vault: at.vault, call })
  assert.equal(sent.length, 2)
  assert.doesNotMatch(sent[0], /Tangerine/)
  assert.match(sent[1], /must appear on it exactly once/)
  assert.deepEqual(got.changes, [])
  assert.equal(await stillFits(wiki, { rel: `${REGISTER}.md`, before: "Tangerine." }), false)
})

test("a date the file does not give is written on the note for the teacher", async (t) => {
  const { prepare, at, wiki } = await setUp(t)
  const prep = await prepare()
  const [file] = prep.files
  const reply = await writeNote(prep, file, {
    call: async () => ({ text: answer("", "- Exam: 2026-12-01") }),
  })
  const saved = await saveNote({ ...at, prep, file, reply })
  const text = await readFile(join(wiki, saved.rel), "utf8")
  assert.match(text, /## Check these against the file\n\n- The date 2026-12-01 is not in anything/)
})

test("an answer that is no note saves nothing, and a failed retry keeps the first", async (t) => {
  const { prepare } = await setUp(t)
  const prep = await prepare()
  const run = (...replies) => {
    const usage = []
    const call = async () => {
      const next = replies.shift()
      if (next instanceof Error) throw next
      return { text: next, usage: { input: 1, output: 1 } }
    }
    return writeNote(prep, prep.files[0], { call, onUsage: (rows) => usage.push(...rows) }).then(
      (r) => ({ ...r, usage }),
    )
  }
  await assert.rejects(run("I cannot help.", "Sorry."), /not a usable note/)
  const kept = await run(answer(change("nope", "x")), new ProviderError("down"))
  assert.equal(kept.title, "Syllabus")
  assert.equal(kept.usage.length, 1)
  assert.equal((await run(answer(change("nope", "x")), "Sorry.")).title, "Syllabus")
})

test("notes are private for good, numbered, and noticed when the file changes", async (t) => {
  const { prepare, at, wiki, vaultRoot, raw, rel } = await setUp(t)
  const git = (...a) => execFileSync("git", a, { cwd: vaultRoot, encoding: "utf8" }).trim()
  git("init", "-q")
  git("add", "-A")
  git("-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-q", "-m", "start")
  const prep = await prepare()
  const [file] = prep.files
  const reply = readNote(`---\npublish: public\n---\n${answer()}`, prep, file)
  const saved = await saveNote({ ...at, prep, file, reply })
  assert.equal(saved.rel, "classes/bio/source-notes/bio-source-syllabus.md")
  assert.deepEqual(saved.missed, [])
  assert.doesNotMatch(await readFile(join(wiki, saved.rel), "utf8"), /publish:/)
  assert.equal(isPublished(saved.rel, "publish: public"), false)
  assert.equal(isPublished("classes/bio/bio.md", "publish: public"), true)
  assert.match(git("log", "-1", "--format=%B"), /^ingest: Biology source: Syllabus$/)
  assert.match(await readFile(join(wiki, "index.md"), "utf8"), /note on `raw\/bio\/syllabus\.txt`/)

  const state = () => readFiles({ vault: wiki, raw, dirs: ["classes/bio"] })
  assert.deepEqual((await state()).get(rel), { note: saved.rel, changed: false })
  await writeFile(join(raw, rel), "A new version, longer than before.")
  assert.equal((await state()).get(rel).changed, true)

  const again = await saveNote({ ...at, prep, file, reply })
  assert.match(again.rel, /syllabus-2\.md$/)
})

test("accepting changes those lines and nothing else, and only while they stand", async (t) => {
  const { prepare, at, wiki } = await setUp(t)
  const prep = await prepare()
  const [found] = readNote(answer(change(A1, NEW_A1)), prep, prep.files[0]).changes
  const c = { ...found, title: "Biology · Assessments", from: "bio/syllabus.txt" }
  const file = join(wiki, c.rel)
  // Saved from Windows, with notes of the teacher's own.
  const start = (await readFile(file, "utf8")) + "\n## Teacher notes\n\nTangerine.\n"
  await writeFile(file, start.replace(/\n/g, "\r\n"))

  await applyChange({ ...at, change: c })
  assert.equal(await readFile(file, "utf8"), start.replace(A1, NEW_A1).replace(/\n/g, "\r\n"))
  assert.match(await readFile(join(wiki, "log.md"), "utf8"), /update \| Suggestion accepted/)

  assert.equal(await stillFits(wiki, c), false)
  await assert.rejects(applyChange({ ...at, change: c }), /has changed since/)
})

test("last year's plans and shared files suggest nothing", async (t) => {
  const old = await setUp(t, { rel: "bio/prior-plans/2025.txt" })
  const prep = await old.prepare()
  assert.equal(readNote(answer(change(A1, NEW_A1)), prep, prep.files[0]).changes.length, 0)

  const shared = await setUp(t, { rel: "shared/handbook.txt", dir: "shared" })
  const sharedPrep = await shared.prepare()
  const [file] = sharedPrep.files
  const reply = readNote(answer(), sharedPrep, file)
  const saved = await saveNote({ ...shared.at, prep: sharedPrep, file, reply })
  assert.equal(saved.rel, "shared/source-notes/shared-source-syllabus.md")
  assert.ok(existsSync(join(shared.wiki, saved.rel)))
})

test("a draft is given the notes on files that are not ticked", async (t) => {
  const { prepare, at, raw, rel } = await setUp(t)
  const prep = await prepare()
  const [file] = prep.files
  await saveNote({ ...at, prep, file, reply: readNote(answer(), prep, file) })
  const draft = (sources) =>
    prepareDraft({
      ...at,
      sources,
      input: { dir: "classes/bio", kind: "lesson", request: "Cells" },
    })
  const without = await draft([])
  assert.match(without.prompt, /<source_note file="raw\/bio\/syllabus\.txt">/)
  assert.doesNotMatch(without.prompt.match(/<links>[\s\S]*<\/links>/)[0], /source/)
  assert.equal((await draft([{ rel, full: join(raw, rel) }])).notes.length, 0)
})

test("waiting suggestions survive quick clicks and a restart", async (t) => {
  const { root } = await setUp(t)
  const path = join(root, "pending.json")
  const store = changeStore(path)
  assert.deepEqual(await store.list(), [])
  await Promise.all([store.add([{ id: "a" }]), store.add([{ id: "b" }]), store.remove("a")])
  assert.deepEqual(await changeStore(path).list(), [{ id: "b" }])
})
