import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { addSourceFile, createCourse, slugCourse, trashCourse } from "./course-workspace.mjs"
import { scaffoldVault } from "./vault-init.mjs"

test("course names become safe, readable codes", () => {
  assert.equal(slugCourse("Art & Design 11"), "art-design-11")
  assert.equal(slugCourse("  Ways of Seeing  "), "ways-of-seeing")
})

const setUp = async () => {
  const root = join(await mkdtemp(join(tmpdir(), "course-workspace-")), "vault")
  const wizard = { name: "Biology", code: "bio", type: "seminar", cohort: "Grade 9", meets: "Mon" }
  await scaffoldVault(
    root,
    {
      school: "Sample School",
      spelling: "US",
      termName: "Fall 2026",
      termStart: "2026-09-01",
      termEnd: "2026-12-18",
      holidays: [],
      bellSchedule: "",
      framework: [
        { name: "Attainment", weight: "60%" },
        { name: "Homework", weight: "40%" },
      ],
      noticeRule: "One week ahead",
      courses: [wizard],
    },
    { git: false },
  )
  const at = {
    configPath: join(root, "config.json"),
    cfg: { courses: [{ dir: "classes/bio", name: "Biology" }] },
    vault: join(root, "wiki"),
    raw: join(root, "raw"),
  }
  return { root, at, read: (rel) => readFile(join(root, rel), "utf8") }
}
const tree = async (dir) =>
  (await readdir(dir, { recursive: true })).map((f) => f.replaceAll("\\", "/")).sort()

test("a course made in the app is the course setup would have made", async () => {
  const { at, read, root } = await setUp()
  const input = { name: "History", code: "hst", type: "seminar", cohort: "Grade 9", meets: "Mon" }
  const { notes } = await createCourse({ ...at, input })
  assert.deepEqual(notes, [])

  const asBio = (text) => text.replaceAll("History", "Biology").replaceAll("hst", "bio")
  for (const side of ["raw", "wiki/classes"])
    assert.deepEqual(
      (await tree(join(root, side, "hst"))).map(asBio),
      await tree(join(root, side, "bio")),
    )
  for (const page of ["hst.md", "assessments/hst-s1-assessments.md"]) {
    // They differ only in saying where they came from.
    const app = asBio(await read(`wiki/classes/hst/${page}`))
      .replaceAll("course form in the app", "onboarding interview")
      .replaceAll("created by the app", "created by course-wiki-setup")
    const setup = await read(`wiki/classes/bio/${asBio(page)}`)
    assert.equal(app, setup)
    assert.doesNotMatch(app, /^publish:/m)
    assert.match(app, /^tags: \[/m)
    assert.match(app, /^sources:\n {2}- \S/m)
  }
})

test("the vault's own records learn of a new course, and forget a removed one", async () => {
  const { at, read, root } = await setUp()
  const before = { claude: await read("CLAUDE.md"), index: await read("wiki/index.md") }
  await createCourse({ ...at, input: { name: "Art: making", code: "art", type: "studio" } })

  assert.match(
    await read("CLAUDE.md"),
    /\| bio \| Biology \|.*\n\| art \| Art: making \| studio \| TBC \| TBC \|\n/,
  )
  const index = await read("wiki/index.md")
  assert.match(index, /\[\[classes\/art\/art\|Art: making\]\]/)
  assert.ok(index.indexOf("classes/art/") < index.indexOf("## Shared"))
  assert.match(await read("wiki/log.md"), /^## \[\d{4}-\d\d-\d\d\] update \| Course added: Art/m)
  // A colon would otherwise make the frontmatter unreadable.
  assert.match(await read("wiki/classes/art/art.md"), /^title: "Art: making"$/m)

  const { trash, notes } = await trashCourse({ ...at, code: "art" })
  assert.deepEqual(notes, [])
  assert.equal(await read("CLAUDE.md"), before.claude)
  assert.equal(await read("wiki/index.md"), before.index)
  assert.match(await read("wiki/log.md"), /update \| Course removed: Art/)
  assert.match(await readFile(join(trash, "vault-records.md"), "utf8"), /\| art \| Art: making \|/)
  assert.ok(await stat(join(root, ".trash")))
})

test("a vault with its own layout is left alone, and the app says what to change", async () => {
  const { at, root } = await setUp()
  await writeFile(join(root, "CLAUDE.md"), "# My own rules\n")
  await writeFile(join(root, "wiki", "index.md"), "# Everything\n")
  const { notes } = await createCourse({ ...at, input: { name: "Art", code: "art" } })
  assert.deepEqual(notes, ["the course table in CLAUDE.md", "index.md"])
  assert.equal(await readFile(join(root, "CLAUDE.md"), "utf8"), "# My own rules\n")
  assert.ok(await stat(join(root, "wiki/classes/art/art.md")))
})

test("a course is configured, and recoverably trashed", async () => {
  const { at, read } = await setUp()
  await createCourse({ ...at, input: { name: "New Course", code: "new-course", type: "studio" } })
  assert.equal(at.cfg.courses[1].dir, "classes/new-course")
  assert.match(await read("wiki/classes/new-course/new-course.md"), /# New Course/)

  const result = await trashCourse({ ...at, code: "new-course" })
  assert.equal(at.cfg.courses.length, 1)
  assert.ok(await stat(join(result.trash, "wiki")))
  assert.ok(await stat(join(result.trash, "raw")))
  assert.equal(JSON.parse(await read("config.json")).courses.length, 1)
})

// raw/ holds originals. Adding a file is the one way the app writes there, and
// it must never cost the teacher a file they already had.
test("adding a source file never replaces one that is already there", async () => {
  const dir = await mkdtemp(join(tmpdir(), "course-workspace-"))
  const incoming = await mkdtemp(join(tmpdir(), "course-workspace-"))
  const full = join(dir, "syllabus.pdf")
  const file = async (name, text) => {
    await writeFile(join(incoming, name), text)
    return join(incoming, name)
  }

  assert.deepEqual(await addSourceFile(full, await file("a", "first version")), { added: true })

  // The same bytes again is a repeat drop, not a conflict.
  assert.deepEqual(await addSourceFile(full, await file("a", "first version")), { added: false })

  // Different bytes under the taken name are refused, and the message says
  // what the teacher can do about it.
  await assert.rejects(addSourceFile(full, await file("b", "other version")), (err) => {
    assert.equal(err.status, 409)
    assert.match(err.message, /syllabus\.pdf/)
    assert.match(err.message, /Trash/)
    return true
  })

  // Nor may a failed one take the original with it.
  await assert.rejects(addSourceFile(full, join(incoming, "gone")))
  await assert.rejects(addSourceFile(join(dir, "new.pdf"), join(incoming, "gone")))

  assert.equal(await readFile(full, "utf8"), "first version")
  assert.deepEqual(await readdir(dir), ["syllabus.pdf"])
})
