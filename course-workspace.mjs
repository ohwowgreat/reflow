// Course workspace lifecycle. Kept separate from the HTTP layer so the
// destructive-looking operations can be tested against temporary vaults.

import { copyFile, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import {
  coursePages,
  forgetCourse,
  nameProblem,
  recordCourse,
  schoolFrom,
} from "./course-pages.mjs"
import { UserError } from "./user-error.mjs"

export const COURSE_CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function slugCourse(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

async function writeConfig(path, cfg) {
  const temp = `${path}.course-studio-${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(cfg, null, 2) + "\n")
  await rename(temp, path)
}

// Returns {course, notes}: `notes` names any of the vault's own records that
// could not be updated, because the page is missing or has been rearranged.
export async function createCourse({ configPath, cfg, vault, raw, input }) {
  const field = (key) =>
    String(input[key] ?? "")
      .replace(/\s+/g, " ")
      .trim()
  const name = field("name")
  const code = field("code").toLowerCase()
  const cohort = field("cohort")
  const meets = field("meets")
  const type = input.type === "studio" ? "studio" : "seminar"
  if (!name) throw new UserError("Course name is required")
  for (const [label, value] of [
    ["Course name", name],
    ["Year or group", cohort],
    ["Meeting times", meets],
  ])
    if (nameProblem(value)) throw new UserError(`${label}: ${nameProblem(value)}`)
  if (!COURSE_CODE.test(code))
    throw new UserError("Course code must use lowercase letters, numbers, and hyphens")
  if (cfg.courses.some((c) => basename(c.dir) === code))
    throw new UserError("That course code already exists", 409)

  const wikiDir = join(vault, "classes", code)
  const rawDir = join(raw, code)
  if ((await stat(wikiDir).catch(() => null)) || (await stat(rawDir).catch(() => null)))
    throw new UserError("A folder already exists for that course code", 409)

  // Filled in before anything is written, so a bad template leaves no folders.
  const calendarPage = cfg.calendarPage ?? "shared/academic-calendar.md"
  const calendar = await readFile(join(vault, calendarPage), "utf8").catch(() => "")
  const details = { name, code, type, cohort, meets }
  const pages = await coursePages(details, schoolFrom(calendar), {
    source: "course form in the app",
    createdBy: "the app",
  })

  const empty = [
    join(wikiDir, "lesson-plans"),
    join(wikiDir, "unit-plans"),
    join(rawDir, "resources"),
    join(rawDir, "transcripts"),
    join(rawDir, "prior-plans"),
  ]
  for (const dir of [...empty, join(wikiDir, "assessments")]) await mkdir(dir, { recursive: true })
  // git keeps no empty folders, so these mark the ones setup marks.
  for (const dir of empty) await writeFile(join(dir, ".gitkeep"), "")

  for (const { rel, content } of pages)
    await writeFile(
      join(vault, rel),
      content.replaceAll("shared/academic-calendar", calendarPage.replace(/\.md$/, "")),
    )

  const course = {
    dir: `classes/${code}`,
    name,
    ...(cohort ? { cohort } : {}),
    overview: `classes/${code}/${code}`,
  }
  cfg.courses.push(course)
  await writeConfig(configPath, cfg)
  const notes = await recordCourse({ root: dirname(raw), wiki: vault, course: details })
  return { course, notes }
}

export async function trashCourse({ configPath, cfg, vault, raw, code }) {
  const course = cfg.courses.find((c) => basename(c.dir) === code)
  if (!course) throw new UserError("Course not found", 404)
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const root = dirname(raw)
  const trash = join(root, ".trash", `${stamp}-${code}`)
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
  const { removed, missed } = await forgetCourse({ root, wiki: vault, code, name: course.name })
  if (removed.table.length || removed.index.length)
    await writeFile(
      join(trash, "vault-records.md"),
      [
        "Lines taken out of the vault when this course was removed. To bring the course back,",
        "return the folders, then paste these where they came from.",
        "",
        "CLAUDE.md, course table:",
        "",
        ...removed.table,
        "",
        "wiki/index.md:",
        "",
        ...removed.index,
        "",
      ].join("\n"),
    )
  return { course, trash, notes: missed }
}

// Source files in raw/ are originals. The vault's schema calls them immutable,
// and a plan may already cite one in its `sources:`, so adding a file must
// never replace one that is there: a silent overwrite destroys the only copy
// of whatever the old name pointed at. The exclusive-create flag makes the
// check and the claim one step, so two uploads cannot race past it.
//
// Dropping the very same file twice is not a conflict, just a no-op. A
// different file under a taken name is refused, and the message says what to
// do: the existing one can go to Trash (recoverable), or the new one renamed.
//
// `from` is a finished file on this disk. The app writes an upload there first,
// so one that is cut off halfway never appears in the vault under its own name.
export async function addSourceFile(full, from) {
  // Taking the name first is what makes the cleanup below safe: from here on
  // the file at `full` is one this call created, never one that was there.
  const claimed = await open(full, "wx").catch((err) => {
    if (err.code !== "EEXIST") throw err
  })
  if (claimed) {
    await claimed.close()
    try {
      await copyFile(from, full)
    } catch (err) {
      await rm(full, { force: true })
      throw err
    }
    return { added: true }
  }
  if (await sameContents(full, from)) return { added: false }
  throw new UserError(
    `“${basename(full)}” is already there with different contents. ` +
      `Move the existing file to Trash first, or rename the new one.`,
    409,
  )
}

// Read side by side in pieces: a recorded lesson does not fit in memory twice.
async function sameContents(a, b) {
  if ((await stat(a)).size !== (await stat(b)).size) return false
  const files = [await open(a), await open(b)]
  try {
    const [x, y] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)]
    for (let at = 0; ; ) {
      const [p, q] = [
        await files[0].read(x, 0, x.length, at),
        await files[1].read(y, 0, y.length, at),
      ]
      if (p.bytesRead !== q.bytesRead) return false
      if (!p.bytesRead) return true
      if (!x.subarray(0, p.bytesRead).equals(y.subarray(0, p.bytesRead))) return false
      at += p.bytesRead
    }
  } finally {
    for (const f of files) await f.close()
  }
}
