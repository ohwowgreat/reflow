import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createCourse, slugCourse, starterPages, trashCourse } from "./course-workspace.mjs"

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
