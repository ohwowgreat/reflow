// Drafting is the one place a model writes into the vault's side of things, so
// these hold it to its half of the bargain: it supplies words, and never
// decides where a page goes, when it happens, or who can see it.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { loadConfig } from "./config.mjs"
import { isPublic } from "./filter.mjs"
import {
  composePage,
  draftOptions,
  prepareDraft,
  prepProblem,
  readReply,
  replyProblems,
  saveDraft,
  sessionDates,
  writeDraft,
} from "./plan-draft.mjs"
import { ProviderError } from "./providers.mjs"
import { makeSite, NO_IDENTITY } from "./test-support.mjs"
import { splitFrontmatter } from "./vault-pages.mjs"

const CAL = {
  termStart: "2026-09-01",
  termEnd: "2026-12-18",
  holidays: [{ from: "2026-10-05", to: "2026-10-09", label: "Fall break" }],
}

const LESSON = `# Diffusion

## At a glance

| | |
|---|---|
| Dates | Wed 2026-09-16 |

## Objectives

1. Explain why the potato shrank

## Teacher notes

- Marmalade.`

async function setUp(t) {
  const s = await makeSite()
  t.after(() => rm(s.root, { recursive: true, force: true, maxRetries: 10 }))
  const cfg = await loadConfig(s.configPath)
  const raw = join(s.vaultRoot, "raw")
  const source = async (rel, text) => {
    await mkdir(join(raw, rel, ".."), { recursive: true })
    await writeFile(join(raw, rel), text)
    return { rel, full: join(raw, rel) }
  }
  const at = { cfg, vault: s.wiki, root: s.vaultRoot }
  const prepare = (input, sources = []) =>
    prepareDraft({ ...at, sources, input: { dir: "classes/bio", ...input } })
  return { ...s, at, source, prepare }
}

test("session dates skip holidays and stop at the end of term", () => {
  const got = sessionDates({ first: "2026-09-30", days: [1, 3], count: 3 }, CAL)
  assert.deepEqual(got.dates, ["Wed 2026-09-30", "Mon 2026-10-12", "Wed 2026-10-14"])
  assert.deepEqual(got.skipped, ["Mon 2026-10-05 (Fall break)", "Wed 2026-10-07 (Fall break)"])
  assert.equal(got.short, 0)

  const late = sessionDates({ first: "2026-12-14", days: [1, 3], count: 5 }, CAL)
  assert.deepEqual(late.dates, ["Mon 2026-12-14", "Wed 2026-12-16"])
  assert.equal(late.short, 3)
})

test("a reply can never publish itself, link into nowhere or keep a wrapper", () => {
  const links = [["classes/bio/bio", "Biology"]]
  const got = readReply(
    "```markdown\n---\npublish: public\ntitle: x\n---\n# Biology Lesson 3: Cells | and [more]\n\nSome [[crumbs]]\n\n" +
      "## At a glance\n\n| a | [[classes/bio/bio\\|Biology]] |\n\n" +
      "See [[classes/bio/nowhere|the next one]], [[made-up]] and ![[pic.png]].\n```",
    links,
  )
  assert.equal(got.title, "Cells and more")
  assert.equal(
    got.body,
    "## At a glance\n\n| a | [[classes/bio/bio\\|Biology]] |\n\nSee the next one, made-up and pic.png.",
  )
})

test("what a draft seems to have made up is named", async (t) => {
  const { prepare } = await setUp(t)
  const prep = await prepare({ kind: "lesson", request: "Diffusion", first: "2026-09-16" })
  const problems = (text) => replyProblems(readReply(text, []), prep)
  assert.deepEqual(problems(LESSON), [])
  const wrong = (from, to) => problems(LESSON.replace(from, to)).join("\n")
  assert.match(wrong("Wed 2026-09-16", "Wed 2026-09-23"), /2026-09-23 is not in anything you gave/)
  assert.match(wrong("Wed 2026-09-16", "Tue 2026-09-16"), /Wed/)
  assert.match(wrong("why the potato", "<the reason>"), /left unfilled: <the reason>/)
  assert.match(wrong("why the", "https://made.up/page"), /web address .*made\.up/)
  assert.match(wrong("## Objectives", "## Aims"), /"Objectives" section is missing/)
  assert.match(wrong("- Marmalade.", "- x\n\n## Homework\n\nRead."), /after Teacher notes/)
  assert.match(wrong("## Teacher notes", "## Extra"), /no Teacher notes/)
})

test("the page is built around the reply, private and in the vault's format", async (t) => {
  const { prepare, source } = await setUp(t)
  const file = await source("bio/resources/Unit: one.txt", "Osmosis and diffusion.")
  const prep = await prepare({ kind: "lesson", number: 4 }, [file])
  const page = composePage(prep, readReply(LESSON, []))
  assert.equal(page.rel, "classes/bio/lesson-plans/bio-s1-lesson-04-diffusion.md")
  const { fm, body } = splitFrontmatter(page.text)
  assert.equal(isPublic(fm), false)
  assert.doesNotMatch(fm, /publish/)
  assert.match(fm, /^title: "Biology Lesson 04: Diffusion"$/m)
  assert.match(fm, /^tags: \[bio, lesson-plan\]$/m)
  assert.match(fm, /^ {2}- "raw\/bio\/resources\/Unit: one\.txt"$/m)
  assert.match(fm, /^ {2}- "\[\[classes\/bio\/assessments\/bio-s1-assessments\]\]"$/m)
  assert.match(
    body,
    /^\n# Biology Lesson 04: Diffusion\n\n\[\[classes\/bio\/bio\|Biology\]\] · Lesson 04\n/,
  )
})

test("only what the teacher was told about is sent, without Teacher notes", async (t) => {
  const { prepare, source, page } = await setUp(t)
  await page(
    "classes/bio/unit-plans/bio-s1-unit-1-cells.md",
    "# Cells\n\nMembranes come second.\n\n## Teacher notes\n\nTangerine.\n",
  )
  await page("classes/bio/lesson-plans/bio-s1-lesson-01-other.md", "# Other\n\nQuince.\n")
  await page("classes/bio/lesson-plans/bio-s1-lesson-02-last.md", "# Last\n\nPersimmon.\n")
  await source("bio/resources/not-ticked.txt", "Kumquat.")
  const file = await source("bio/resources/ticked.txt", "Osmosis.")
  const prep = await prepare({ kind: "lesson", unit: "bio-s1-unit-1-cells.md" }, [file])
  assert.equal(prep.number, 3)
  assert.match(prep.prompt, /Osmosis\.[\s\S]*Membranes come second\.[\s\S]*Persimmon/)
  assert.doesNotMatch(prep.prompt, /Tangerine|Quince|Kumquat/)
  assert.ok(prep.pages.some((p) => p.rel === "classes/bio/unit-plans/bio-s1-unit-1-cells.md"))
  assert.equal(prepProblem(prep), null)

  const bad = await prepare({ kind: "lesson" }, [await source("bio/x.pdf", "not a pdf")])
  assert.match(prepProblem(bad), /One file cannot be read/)
})

test("choices that cannot work are refused before anything is sent", async (t) => {
  const { prepare, page, at } = await setUp(t)
  await page("classes/bio/lesson-plans/bio-s1-lesson-03-x.md", "# X\n")
  const no = (input, why) => assert.rejects(prepare({ request: "Cells", ...input }), why)
  await no({ request: "" }, /Choose a source file/)
  await no({ kind: "lesson", number: 3 }, /already has a lesson 3/)
  await no({ kind: "lesson", first: "2026-10-06" }, /day off: Fall break/)
  await no({ kind: "lesson", first: "2027-02-01" }, /outside your term/)
  await no({ kind: "lesson", first: "2026-09-31" }, /not a real one|outside/)
  await no({ kind: "unit", first: "2026-09-02", count: 4 }, /which days/)
  await no({ dir: "classes/nope" }, /which course/)
  await no({ kind: "lesson", unit: "../../../secret.md" }, /no longer in your vault/)
  assert.deepEqual(await draftOptions({ ...at, dir: "classes/bio" }), {
    style: "studio",
    next: { unit: 1, studio: 4, seminar: 1 },
  })
})

test("a faulty draft gets one correction, and the better of the two is kept", async (t) => {
  const { prepare } = await setUp(t)
  const prep = await prepare({ kind: "lesson", request: "Diffusion", first: "2026-09-16" })
  const run = async (...replies) => {
    const asked = []
    const spent = []
    const call = async (_, user) => {
      asked.push(user)
      const text = replies.shift()
      if (text instanceof Error) throw text
      return { text, usage: { input: 1, output: 1 } }
    }
    const got = await writeDraft(prep, { call, onUsage: (rows) => spent.push(...rows) })
    return { ...got, asked, spent }
  }
  const faulty = LESSON.replace("2026-09-16", "2026-09-23")
  assert.equal((await run(LESSON)).asked.length, 1)

  const fixed = await run(faulty, LESSON)
  assert.deepEqual(fixed.problems, [])
  assert.match(fixed.asked[1], /2026-09-23 is not in anything you gave it/)
  assert.equal(fixed.spent.length, 2)

  const worse = await run(faulty, "nonsense")
  assert.equal(worse.title, "Diffusion")
  assert.match(worse.problems.join(), /2026-09-23 is not.*leaves out the session on Wed 2026-09-16/)
  assert.equal((await run(faulty, new ProviderError("down"))).title, "Diffusion")

  await assert.rejects(run(new ProviderError("x", { cutOff: true })), /too long.*smaller/)
})

test("saving adds one private page, its records, and a commit of only those", async (t) => {
  const { prepare, at, wiki, vaultRoot } = await setUp(t)
  const before = { ...process.env }
  t.after(() => {
    for (const k of Object.keys(NO_IDENTITY)) delete process.env[k]
    Object.assign(process.env, before)
  })
  Object.assign(process.env, NO_IDENTITY)
  const git = (...a) => execFileSync("git", a, { cwd: vaultRoot, encoding: "utf8" }).trim()
  git("init", "-q")
  git("add", "-A")
  git("-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-q", "-m", "start")
  await writeFile(join(wiki, "shared", "mine.md"), "half a thought\n")

  const prep = await prepare({ kind: "lesson", request: "Diffusion" })
  const reply = readReply(LESSON.replace("Wed 2026-09-16", "TBC"), [])
  const saved = await saveDraft({ ...at, prep, reply })
  assert.equal(saved.rel, "classes/bio/lesson-plans/bio-s1-lesson-01-diffusion.md")
  assert.deepEqual(saved.notes, [])
  assert.equal(saved.committed, true)
  const index = await readFile(join(wiki, "index.md"), "utf8")
  assert.match(
    index,
    /assessments\]\].*\n- \[\[classes\/bio\/lesson-plans\/bio-s1-lesson-01-diffusion\|/,
  )
  assert.match(await readFile(join(wiki, "log.md"), "utf8"), /ingest \| Drafted: Biology Lesson 01/)
  assert.match(git("log", "-1", "--format=%b"), /Pilot-Draft: true/)
  assert.equal(git("show", "--name-only", "--format=").split("\n").length, 3)
  assert.match(git("status", "--porcelain"), /mine\.md/)

  // The same draft again: the number is taken by now, so it moves up.
  const again = await saveDraft({ ...at, prep, reply })
  assert.equal(again.renumbered, true)
  assert.match(again.rel, /lesson-02-diffusion/)
  assert.ok(existsSync(join(wiki, saved.rel)))
})
