// course-pages.mjs — what a new course looks like, wherever it is created.
//
// The setup wizard and the app both create courses. They used to do it from
// two separate descriptions, so a course's register had a different filename
// and its pages lacked the `tags` and `sources` the vault's schema requires,
// depending on which door it came in by. Both now fill the same templates, and
// both keep the vault's own records: the course table in CLAUDE.md, the index
// and the log, which is where the planning agent looks to learn what exists.

import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

const TEMPLATES = join(import.meta.dirname, "vault-templates")
export const template = async (name) =>
  (await readFile(join(TEMPLATES, name), "utf8")).replace(/\r\n/g, "\n")

export const today = () => new Date().toISOString().slice(0, 10)

// Every {{PLACEHOLDER}} must have a value; a leftover would ship template
// syntax into a teacher's schema file.
export function fill(tpl, values) {
  return tpl
    .replace(/\{\{([A-Z_]+)\}\}/g, (token, key) => {
      if (!(key in values)) throw new Error(`No value for placeholder ${token}`)
      return values[key]
    })
    .replace(/[ \t]+$/gm, "")
}

// Names go into links, tables and frontmatter, where these characters would
// end the link or the cell early. Returns the complaint, or undefined.
export const nameProblem = (value) =>
  /[|[\]<>"\\{}\n]/.test(value ?? "") ? `Leave out | [ ] < > { } \\ and " here.` : undefined

// "Physics: motion", "2026" and "On" are not plain text to YAML; most names are.
const yamlText = (v) =>
  /^\p{L}[\p{L}\p{N} &'’,.()/·–—-]*$/u.test(v) && !/^(?:true|false|null|yes|no|on|off)$/i.test(v)
    ? v
    : JSON.stringify(v)

// The register numbers graded items A1, A2…; if the school's framework has a
// category beginning with A, the page says that is what the letter means.
const codeNote = (framework) => {
  const category = framework
    .split("\n")
    .slice(2)
    .map((row) => cells(row)[0])
    .find((name) => /^a/i.test(name))
  return category ? ` (A for ${category} in the school framework)` : ""
}

export const registerPage = (code) => `classes/${code}/assessments/${code}-s1-assessments`

// The two pages every course starts with, as {rel, content}.
//   course: { name, code, type, cohort, meets, graded, syllabus }
//   school: { DATE, TERM_NAME, FRAMEWORK_TABLE, noticeRule }
//   origin: { source, createdBy }, how the pages say where they came from
export async function coursePages(course, school, origin) {
  const values = {
    ...school,
    COURSE_CODE: course.code,
    COURSE_NAME: course.name,
    COURSE_TITLE: yamlText(course.name),
    REGISTER_TITLE: JSON.stringify(`${course.name} · Assessments`),
    COHORT: course.cohort || "TBC",
    MEETING_PATTERN: course.meets || "TBC",
    GRADED_SUMMARY: course.graded || "TBC — see the register",
    SYLLABUS_LINE: course.syllabus ? `Follows ${course.syllabus}.` : "",
    NOTICE_RULE_LINE: school.noticeRule ? `Notice rule: ${school.noticeRule}` : "",
    CODE_MAPPING_NOTE: codeNote(school.FRAMEWORK_TABLE),
    SOURCE: origin.source,
    CREATED_BY: origin.createdBy,
  }
  const overview =
    course.type === "seminar" ? "course-overview-seminar.md" : "course-overview-studio.md"
  return [
    {
      rel: `classes/${course.code}/${course.code}.md`,
      content: fill(await template(overview), values),
    },
    {
      rel: `${registerPage(course.code)}.md`,
      content: fill(await template("assessment-register.md"), values),
    },
  ]
}

// What the school's calendar page already says, so a course added in March
// starts with the same framework as one created at setup.
export function schoolFrom(calendarPage) {
  const page = (calendarPage ?? "").replace(/\r\n/g, "\n")
  const framework = page.match(/^Grading framework:\n\n((?:\|.*(?:\n|$))+)/m)?.[1].trim()
  return {
    DATE: today(),
    TERM_NAME: page.match(/^\|\s*Term\s*\|\s*(.+?)\s*\|\s*$/m)?.[1] ?? "this term",
    FRAMEWORK_TABLE: framework ?? "TBC — no grading framework in the academic calendar yet.",
    noticeRule: page.match(/^Notice rule: (.+)$/m)?.[1],
  }
}

export const courseRow = (c) =>
  `| ${c.code} | ${c.name} | ${c.type} | ${c.cohort || "TBC"} | ${c.meets || "TBC"} |`

export const courseIndexLines = (c) => [
  `- [[classes/${c.code}/${c.code}|${c.name}]] — ${c.type}, ${c.cohort || "TBC"}, meets ${c.meets || "TBC"}`,
  `- [[${registerPage(c.code)}|${c.name} assessments]] — register skeleton; dates TBC`,
]

// ── The vault's own records ─────────────────────────────────────────────────
// These pages are the teacher's and may have been rearranged. Each edit finds
// its place or reports that it could not; it never guesses.

async function editPage(file, edit) {
  const raw = await readFile(file, "utf8").catch(() => null)
  if (raw === null) return false
  const crlf = /\r\n/.test(raw)
  const next = edit(raw.replace(/\r\n/g, "\n"))
  if (next === null) return false
  await writeFile(file, crlf ? next.replace(/\n/g, "\r\n") : next)
  return true
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim())

// The table whose heading row starts "| Code | Course |": [first row, end).
function courseTable(lines) {
  const head = lines.findIndex((l) => /^\|\s*Code\s*\|\s*Course\s*\|/i.test(l))
  if (head < 0) return null
  let end = head + 1
  while (end < lines.length && lines[end].startsWith("|")) end++
  return { head, first: Math.min(head + 2, end), end }
}

export const appendLog = (wiki, title, note, op = "update") =>
  editPage(
    join(wiki, "log.md"),
    (page) => `${page.trimEnd()}\n\n## [${today()}] ${op} | ${title}\n\n${note}\n`,
  )

const missed = (done) =>
  Object.entries(done)
    .filter(([, ok]) => !ok)
    .map(([where]) => where)

// Returns the places that could not be updated, by name, for the app to say.
export async function recordCourse({ root, wiki, course }) {
  const table = await editPage(join(root, "CLAUDE.md"), (page) => {
    const lines = page.split("\n")
    const at = courseTable(lines)
    if (!at) return null
    // A teacher may have added a column; fill the ones we know by name.
    const known = Object.fromEntries(
      ["code", "course", "type", "cohort", "meets"].map((k, i) => [k, cells(courseRow(course))[i]]),
    )
    const row = cells(lines[at.head]).map((h) => known[h.toLowerCase()] ?? "")
    lines.splice(at.end, 0, `| ${row.join(" | ")} |`)
    return lines.join("\n")
  })
  const index = await editPage(join(wiki, "index.md"), (page) => {
    const lines = page.split("\n")
    const head = lines.findIndex((l) => /^##\s+Courses\s*$/i.test(l))
    if (head < 0) return null
    let end = lines.findIndex((l, i) => i > head && /^#{1,2}\s/.test(l))
    if (end < 0) end = lines.length
    while (end > head + 1 && !lines[end - 1].trim()) end--
    const added = courseIndexLines(course)
    lines.splice(end, 0, ...(end === head + 1 ? ["", ...added] : added))
    return lines.join("\n")
  })
  const log = await appendLog(
    wiki,
    `Course added: ${course.name}`,
    `Created in the app: [[classes/${course.code}/${course.code}|${course.name}]] and its assessment register, both private.`,
  )
  return missed({ "the course table in CLAUDE.md": table, "index.md": index, "log.md": log })
}

// A page written in the app: its line in the index goes under its course's own
// lines, and the log says what it was written from.
export async function recordPage({ wiki, dir, rel, title, line, did, note, op = "ingest" }) {
  const target = rel.replace(/\.md$/, "")
  const index = await editPage(join(wiki, "index.md"), (page) => {
    const lines = page.split("\n")
    const last = lines.findLastIndex((l) =>
      l
        .trim()
        .replace(/^[-*]\s+/, "")
        .startsWith(`[[${dir}/`),
    )
    if (last < 0) return null
    lines.splice(last + 1, 0, `- [[${target}|${title}]] — ${line}`)
    return lines.join("\n")
  })
  const log = await appendLog(wiki, `${did}: ${title}`, note, op)
  return missed({ "index.md": index, "log.md": log })
}

// "seminar" or "studio" as the vault's own course table has it, or null.
export async function courseType(root, code) {
  const page = await readFile(join(root, "CLAUDE.md"), "utf8").catch(() => "")
  const lines = page.replace(/\r\n/g, "\n").split("\n")
  const at = courseTable(lines)
  if (!at) return null
  const column = cells(lines[at.head]).findIndex((h) => /^type$/i.test(h))
  const row = lines
    .slice(at.first, at.end)
    .map(cells)
    .find((r) => r[0].replace(/`/g, "") === code)
  return /^(seminar|studio)$/i.exec(row?.[column] ?? "")?.[1].toLowerCase() ?? null
}

// `removed` holds the lines taken out, kept with the trashed course so putting
// it back is a paste rather than a reconstruction.
export async function forgetCourse({ root, wiki, code, name }) {
  const removed = { table: [], index: [] }
  const table = await editPage(join(root, "CLAUDE.md"), (page) => {
    const lines = page.split("\n")
    const at = courseTable(lines)
    if (!at) return null
    return lines
      .filter((l, i) => {
        const hit = i >= at.first && i < at.end && cells(l)[0].replace(/`/g, "") === code
        if (hit) removed.table.push(l)
        return !hit
      })
      .join("\n")
  })
  const index = await editPage(join(wiki, "index.md"), (page) =>
    page
      .split("\n")
      .filter((l) => {
        const hit = /^\s*[-*]\s+\[\[/.test(l) && l.trim().slice(2).startsWith(`[[classes/${code}/`)
        if (hit) removed.index.push(l)
        return !hit
      })
      .join("\n"),
  )
  const log = await appendLog(
    wiki,
    `Course removed: ${name}`,
    `Removed in the app. Its pages and source files are in the vault's \`.trash/\` folder.`,
  )
  return {
    removed,
    missed: missed({ "the course table in CLAUDE.md": table, "index.md": index, "log.md": log }),
  }
}
