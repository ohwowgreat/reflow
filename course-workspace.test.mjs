import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import {
  addSourceFile,
  createCourse,
  slugCourse,
  starterPages,
  trashCourse,
} from "./course-workspace.mjs"

test("course names become safe, readable codes", () => {
  assert.equal(slugCourse("Art & Design 11"), "art-design-11")
  assert.equal(slugCourse("  Ways of Seeing  "), "ways-of-seeing")
})

test("starter pages are private and keep Teacher notes last", () => {
  for (const page of Object.values(starterPages({ name: "Art", code: "art" }))) {
    assert.doesNotMatch(page, /^publish:/m)
    assert.match(page, /## Teacher notes\n[\s\S]+$/)
  }
})

test("a course is scaffolded, configured, and recoverably trashed", async () => {
  const root = await mkdtemp(join(tmpdir(), "course-studio-"))
  const vault = join(root, "wiki")
  const raw = join(root, "raw")
  const configPath = join(root, "config.json")
  await mkdir(vault, { recursive: true })
  const cfg = { courses: [] }
  await createCourse({
    configPath,
    cfg,
    vault,
    raw,
    input: { name: "New Course", code: "new-course", cohort: "Grade 9", type: "studio" },
  })
  assert.equal(cfg.courses[0].dir, "classes/new-course")
  assert.ok(await stat(join(vault, "classes/new-course/lesson-plans")))
  assert.ok(await stat(join(raw, "new-course/resources")))
  assert.match(
    await readFile(join(vault, "classes/new-course/new-course.md"), "utf8"),
    /# New Course/,
  )

  const result = await trashCourse({ configPath, cfg, vault, raw, code: "new-course" })
  assert.equal(cfg.courses.length, 0)
  assert.ok(await stat(join(result.trash, "wiki")))
  assert.ok(await stat(join(result.trash, "raw")))
  assert.equal(JSON.parse(await readFile(configPath, "utf8")).courses.length, 0)
})

// raw/ holds originals. Adding a file is the one way the app writes there, and
// it must never cost the teacher a file they already had.
test("adding a source file never replaces one that is already there", async () => {
  const dir = await mkdtemp(join(tmpdir(), "course-studio-"))
  const full = join(dir, "syllabus.pdf")

  assert.deepEqual(await addSourceFile(full, Buffer.from("first version")), { added: true })

  // The same bytes again is a repeat drop, not a conflict.
  assert.deepEqual(await addSourceFile(full, Buffer.from("first version")), { added: false })

  // Different bytes under the taken name are refused, and the message says
  // what the teacher can do about it.
  await assert.rejects(addSourceFile(full, Buffer.from("second version")), (err) => {
    assert.equal(err.code, "EEXIST")
    assert.match(err.message, /syllabus\.pdf/)
    assert.match(err.message, /Trash/)
    return true
  })

  assert.equal(await readFile(full, "utf8"), "first version")
  assert.deepEqual(await readdir(dir), ["syllabus.pdf"])
})
