// Course workspace lifecycle. Kept separate from the HTTP layer so the
// destructive-looking operations can be tested against temporary vaults.

import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

export const COURSE_CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function slugCourse(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

const yamlText = (value) => JSON.stringify(String(value))
const date = () => new Date().toISOString().slice(0, 10)

export function starterPages({ name, code, cohort = "", type = "seminar" }) {
  const studio = type === "studio"
  const overview = `---
title: ${yamlText(name)}
last_updated: ${date()}
related: []
---

# ${name}

${cohort ? `${cohort}\n\n` : ""}${studio ? "A studio course organized around projects, processes, and reflection." : "A course organized around questions, lessons, and discussion."}

## Course outline

Add the course overview, essential questions, and learning sequence here.

## Teacher notes

This section and everything below it stay private. Use it for planning decisions, constraints, and reminders.
`
  const assessment = `---
title: ${yamlText(`${name} assessments`)}
last_updated: ${date()}
related:
  - "[[classes/${code}/${code}|${name}]]"
---

# Assessments

Assessment dates and student-facing guidance will appear here.

## Teacher notes

Keep rubrics, moderation notes, and draft decisions below this heading.
`
  return { overview, assessment }
}

async function writeConfig(path, cfg) {
  const temp = `${path}.course-studio-${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(cfg, null, 2) + "\n")
  await rename(temp, path)
}

export async function createCourse({ configPath, cfg, vault, raw, input }) {
  const name = String(input.name ?? "").trim()
  const code = String(input.code ?? "")
    .trim()
    .toLowerCase()
  const cohort = String(input.cohort ?? "").trim()
  const type = input.type === "studio" ? "studio" : "seminar"
  if (!name) throw new Error("Course name is required")
  if (!COURSE_CODE.test(code))
    throw new Error("Course code must use lowercase letters, numbers, and hyphens")
  if (cfg.courses.some((c) => basename(c.dir) === code))
    throw new Error("That course code already exists")

  const wikiDir = join(vault, "classes", code)
  const rawDir = join(raw, code)
  if ((await stat(wikiDir).catch(() => null)) || (await stat(rawDir).catch(() => null)))
    throw new Error("A folder already exists for that course code")

  for (const dir of [
    wikiDir,
    join(wikiDir, "lesson-plans"),
    join(wikiDir, "unit-plans"),
    join(wikiDir, "assessments"),
    join(rawDir, "resources"),
    join(rawDir, "transcripts"),
    join(rawDir, "prior-plans"),
  ])
    await mkdir(dir, { recursive: true })

  const pages = starterPages({ name, code, cohort, type })
  await writeFile(join(wikiDir, `${code}.md`), pages.overview)
  await writeFile(join(wikiDir, "assessments", `${code}-assessments.md`), pages.assessment)

  const course = {
    dir: `classes/${code}`,
    name,
    ...(cohort ? { cohort } : {}),
    overview: `classes/${code}/${code}`,
  }
  cfg.courses.push(course)
  await writeConfig(configPath, cfg)
  return course
}

export async function trashCourse({ configPath, cfg, vault, raw, code }) {
  const course = cfg.courses.find((c) => basename(c.dir) === code)
  if (!course) throw new Error("Course not found")
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const trash = join(dirname(vault), ".trash", `${stamp}-${code}`)
  await mkdir(trash, { recursive: true })

  const moved = []
  for (const [from, label] of [
    [join(vault, course.dir), "wiki"],
    [join(raw, code), "raw"],
  ]) {
    if (!(await stat(from).catch(() => null))) continue
    const to = join(trash, label)
    await rename(from, to)
    moved.push([from, to])
  }

  try {
    cfg.courses = cfg.courses.filter((c) => basename(c.dir) !== code)
    await writeConfig(configPath, cfg)
    await writeFile(join(trash, "course.json"), JSON.stringify(course, null, 2) + "\n")
  } catch (err) {
    for (const [from, to] of moved.reverse()) await rename(to, from).catch(() => {})
    throw err
  }
  return { course, trash }
}

// Source files in raw/ are originals. The vault's schema calls them immutable,
// and a plan may already cite one in its `sources:`, so adding a file must
// never replace one that is there: a silent overwrite destroys the only copy
// of whatever the old name pointed at. The exclusive-create flag makes the
// check and the write one step, so two uploads cannot race past it.
//
// Dropping the very same file twice is not a conflict, just a no-op. A
// different file under a taken name is refused, and the message says what to
// do: the existing one can go to Trash (recoverable), or the new one renamed.
export async function addSourceFile(full, data) {
  try {
    await writeFile(full, data, { flag: "wx" })
    return { added: true }
  } catch (err) {
    if (err.code !== "EEXIST") throw err
  }
  if ((await readFile(full)).equals(data)) return { added: false }
  const err = new Error(
    `“${basename(full)}” is already there with different contents. ` +
      `Move the existing file to Trash first, or rename the new one.`,
  )
  err.code = "EEXIST"
  throw err
}
