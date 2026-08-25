// vault-init.mjs — create a course vault from nothing.
//
// Until now the wizard dead-ended here: no vault meant "create the vault first
// with the course-wiki-setup skill", and that skill only ever existed on one
// machine. This module is that skill's build procedure as code, driven by the
// same interview, from the same templates (vault-templates/). A teacher with
// nothing but this repo gets the folder structure, the schema (CLAUDE.md and
// AGENTS.md), a machine-readable academic calendar, and one overview and one
// assessment-register skeleton per course.
//
// Two deliberate limits, both from the skill:
// - No lesson or unit pages are created. Those come from ingesting real
//   sources, so they are grounded rather than invented.
// - Nothing the scaffold writes carries `publish: public`. The vault is born
//   safe-by-default; publishing is the teacher's per-page decision later.

import { mkdir, readFile, writeFile, access } from "node:fs/promises"
import { join, dirname } from "node:path"
import { homedir } from "node:os"
import { execFile as execFileCb } from "node:child_process"
import { promisify } from "node:util"
import { text, select, confirm, isCancel, cancel, log } from "@clack/prompts"
import { parseCalendar } from "./date-check.mjs"

const execFile = promisify(execFileCb)
const TEMPLATES = join(import.meta.dirname, "vault-templates")

const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

const today = () => new Date().toISOString().slice(0, 10)

// Every {{PLACEHOLDER}} must have a value; a leftover would ship template
// syntax into a teacher's schema file.
export function fill(template, values) {
  return template
    .replace(/\{\{([A-Z_]+)\}\}/g, (token, key) => {
      if (!(key in values)) throw new Error(`No value for placeholder ${token}`)
      return values[key]
    })
    .replace(/[ \t]+$/gm, "")
}

// "Ways of Seeing" → wos, "Biology" → biology, "AP Art History" → aah.
// A suggestion only; the interview lets the teacher change it.
export function suggestCode(name) {
  const words = (name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .split(/[\s-]+/)
    .filter(Boolean)
  if (!words.length) return ""
  const code = words.length === 1 ? words[0] : words.map((w) => w[0]).join("")
  return code.slice(0, 12)
}

const ISO = /^\d{4}-\d\d-\d\d$/
const isDate = (v) => ISO.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z"))

// "National Day 2026-10-01..2026-10-07" or "Sports day 2026-11-06".
export function parseHolidayEntry(entry) {
  const m = (entry ?? "")
    .trim()
    .match(/^(.*?)\s*(\d{4}-\d\d-\d\d)(?:\s*\.\.\s*(\d{4}-\d\d-\d\d))?$/)
  if (!m) return null
  const [, label, from, to] = m
  if (!isDate(from) || (to && !isDate(to))) return null
  if (to && to < from) return null
  return { label: label || "holiday", from, to: to ?? from }
}

// ── Derived template values ─────────────────────────────────────────────────

function calendarValues(a) {
  const holidayLines = a.holidays
    .map((h) => `  - ${h.from}${h.to !== h.from ? ".." + h.to : ""} ${h.label}`)
    .join("\n")
  const holidayTable = a.holidays.length
    ? ["| Holiday | Dates |", "|---|---|"]
        .concat(
          a.holidays.map(
            (h) => `| ${h.label} | ${h.from}${h.to !== h.from ? " .. " + h.to : ""} |`,
          ),
        )
        .join("\n")
    : "None recorded at setup. Record new ones here and in the frontmatter as the school announces them."
  const frameworkTable = a.framework.length
    ? ["| Category | Weight |", "|---|---|"]
        .concat(a.framework.map((f) => `| ${f.name} | ${f.weight} |`))
        .join("\n")
    : "TBC — no grading framework recorded at setup."
  const rules = [
    frameworkTable === "TBC — no grading framework recorded at setup."
      ? ""
      : "Grading framework:\n\n" + frameworkTable,
    a.noticeRule ? `Notice rule: ${a.noticeRule}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
  return {
    HOLIDAY_LINES: holidayLines,
    HOLIDAY_TABLE: holidayTable,
    BELL_SCHEDULE:
      a.bellSchedule ||
      "TBC — not recorded at setup. Add period times here when they matter to planning.",
    ASSESSMENT_RULES: rules || "TBC — no school assessment rules recorded at setup.",
    FRAMEWORK_TABLE: frameworkTable,
  }
}

// ── The scaffold ────────────────────────────────────────────────────────────

// answers: { school, spelling: "US"|"UK", termName, termStart, termEnd,
//   holidays: [{label,from,to}], bellSchedule, framework: [{name,weight}],
//   noticeRule, courses: [{name, code, type: "studio"|"seminar", cohort,
//   meets, graded, syllabus}] }
// termStart/termEnd are ISO dates or the literal "TBC" — never guessed.
export async function scaffoldVault(root, answers, { git = true } = {}) {
  if ((await exists(join(root, "CLAUDE.md"))) || (await exists(join(root, "wiki"))))
    throw new Error(`${root} already holds a vault. Refusing to overwrite it.`)

  const a = answers
  const DATE = today()
  const tpl = async (name) => readFile(join(TEMPLATES, name), "utf8")
  const cal = calendarValues(a)
  const shared = {
    DATE,
    SCHOOL: a.school,
    SPELLING: a.spelling === "UK" ? "UK English" : "US English",
    TERM_NAME: a.termName,
    TERM_START: a.termStart,
    TERM_END: a.termEnd,
  }

  // Directories, with .gitkeep in the leaves that start empty.
  const keep = []
  const dirs = [join(root, "raw", "shared"), join(root, "wiki", "shared")]
  keep.push(join(root, "raw", "shared"))
  for (const c of a.courses) {
    for (const sub of ["resources", "transcripts", "prior-plans"]) {
      dirs.push(join(root, "raw", c.code, sub))
      keep.push(join(root, "raw", c.code, sub))
    }
    for (const sub of ["unit-plans", "lesson-plans", "assessments"]) {
      dirs.push(join(root, "wiki", "classes", c.code, sub))
      if (sub !== "assessments") keep.push(join(root, "wiki", "classes", c.code, sub))
    }
  }
  for (const d of dirs) await mkdir(d, { recursive: true })
  for (const d of keep) await writeFile(join(d, ".gitkeep"), "")

  const written = []
  const write = async (rel, content) => {
    await writeFile(join(root, rel), content)
    written.push(rel)
  }

  // The schema pair.
  const coursesTable = a.courses
    .map((c) => `| ${c.code} | ${c.name} | ${c.type} | ${c.cohort} | ${c.meets} |`)
    .join("\n")
  await write("CLAUDE.md", fill(await tpl("CLAUDE.md"), { ...shared, COURSES_TABLE: coursesTable }))
  await write("AGENTS.md", fill(await tpl("AGENTS.md"), shared))

  // The calendar the date lint reads.
  await write(
    "wiki/shared/academic-calendar.md",
    fill(await tpl("academic-calendar.md"), { ...shared, ...cal }),
  )

  // Per course: an overview by type and a register skeleton.
  const aCat = a.framework.find((f) => /^a/i.test(f.name))?.name
  for (const c of a.courses) {
    const per = {
      ...shared,
      COURSE_CODE: c.code,
      COURSE_NAME: c.name,
      COHORT: c.cohort,
      MEETING_PATTERN: c.meets,
      GRADED_SUMMARY: c.graded || "TBC — see the register",
      SYLLABUS_LINE: c.syllabus ? `Follows ${c.syllabus}.` : "",
      FRAMEWORK_TABLE: cal.FRAMEWORK_TABLE,
      NOTICE_RULE_LINE: a.noticeRule ? `Notice rule: ${a.noticeRule}` : "",
      CODE_MAPPING_NOTE: aCat ? ` (A for ${aCat} in the school framework)` : "",
    }
    const overviewTpl =
      c.type === "seminar" ? "course-overview-seminar.md" : "course-overview-studio.md"
    await write(join("wiki", "classes", c.code, `${c.code}.md`), fill(await tpl(overviewTpl), per))
    await write(
      join("wiki", "classes", c.code, "assessments", `${c.code}-s1-assessments.md`),
      fill(await tpl("assessment-register.md"), per),
    )
  }

  // The catalog and the timeline.
  const indexLines = a.courses
    .flatMap((c) => [
      `- [[classes/${c.code}/${c.code}|${c.name}]] — ${c.type}, ${c.cohort}, meets ${c.meets}`,
      `- [[classes/${c.code}/assessments/${c.code}-s1-assessments|${c.name} assessments]] — register skeleton from setup; dates TBC`,
    ])
    .join("\n")
  await write("wiki/index.md", fill(await tpl("index.md"), { COURSE_INDEX_LINES: indexLines }))
  await write(
    "wiki/log.md",
    fill(await tpl("log.md"), {
      ...shared,
      COURSE_LIST: a.courses.map((c) => `${c.name} (${c.type})`).join(", "),
    }),
  )
  await write(".gitignore", await tpl("gitignore"))

  // Verify before reporting: the skill's own final step. A leftover
  // placeholder or an unparseable calendar is a bug, not a teacher problem.
  for (const rel of written) {
    const body = await readFile(join(root, rel), "utf8")
    const leftover = body.match(/\{\{[A-Z_]+\}\}/)
    if (leftover) throw new Error(`${rel} still contains ${leftover[0]} after the scaffold.`)
  }
  const parsed = parseCalendar(
    await readFile(join(root, "wiki/shared/academic-calendar.md"), "utf8"),
  )
  if (a.termStart !== "TBC" && parsed.termStart !== a.termStart)
    throw new Error("The calendar frontmatter did not round-trip through the date lint's parser.")

  // Version the birth of the vault. Optional: a machine without git still
  // gets a working vault, just not a versioned one.
  let versioned = false
  if (git && !(await exists(join(root, ".git")))) {
    try {
      await execFile("git", ["init"], { cwd: root })
      await execFile("git", ["add", "-A"], { cwd: root })
      await execFile("git", ["commit", "-m", "chore: initialize course wiki"], { cwd: root })
      versioned = true
    } catch {
      versioned = false
    }
  }

  return { root, written, versioned, calendar: parsed }
}

// ── The interview ───────────────────────────────────────────────────────────

// Grouped the way the skill groups them: school and term, then the courses.
// Anything unknown becomes a TBC the vault's lint keeps surfacing; nothing is
// ever guessed on the teacher's behalf.
export async function runVaultInterview() {
  const ask = async (value) => {
    if (isCancel(value)) {
      cancel("Setup cancelled. Nothing was changed.")
      process.exit(0)
    }
    return value
  }

  log.info("A few questions to set the vault up. Answer TBC where you do not know yet.")

  const school = await ask(
    await text({
      message: "School name, as it should appear on pages",
      validate: (v) => (v?.trim() ? undefined : "Required."),
    }),
  )
  const spelling = await ask(
    await select({
      message: "Spelling in your planning pages",
      options: [
        { value: "US", label: "US English", hint: "color, analyze, catalog" },
        { value: "UK", label: "UK English", hint: "colour, analyse, catalogue" },
      ],
    }),
  )
  const termName = await ask(
    await text({
      message: "Term or semester name",
      placeholder: "Semester 1, 2026–27",
      validate: (v) => (v?.trim() ? undefined : "Required."),
    }),
  )
  const askDate = async (message) =>
    ask(
      await text({
        message,
        placeholder: "YYYY-MM-DD, or TBC if not announced yet",
        validate: (v) => {
          const t = v?.trim()
          if (!t) return "Required. TBC is a valid answer."
          if (t.toUpperCase() !== "TBC" && !isDate(t)) return "Write it YYYY-MM-DD, or TBC."
        },
      }),
    ).then((v) => (v.trim().toUpperCase() === "TBC" ? "TBC" : v.trim()))
  const termStart = await askDate("First day of term")
  const termEnd = await askDate("Last day of term")
  if (termStart !== "TBC" && termEnd !== "TBC" && termEnd < termStart)
    log.warn(
      "The last day is before the first. The scaffold will write what you said; fix it in the calendar page.",
    )
  if (termStart === "TBC" || termEnd === "TBC")
    log.warn(
      "Without term dates the date lint holds every dated page back from publishing. Add them to the calendar page when the school announces them.",
    )

  const holidays = []
  for (;;) {
    const entry = await ask(
      await text({
        message: holidays.length
          ? "Another holiday or no-class day? (leave empty to finish)"
          : "Holidays and no-class days inside the term, one at a time (leave empty to skip)",
        placeholder: "National Day 2026-10-01..2026-10-07",
      }),
    )
    if (!entry?.trim()) break
    const parsed = parseHolidayEntry(entry)
    if (!parsed) {
      log.warn(
        'Could not read that. Write it like "National Day 2026-10-01..2026-10-07" or "Sports day 2026-11-06".',
      )
      continue
    }
    if (
      termStart !== "TBC" &&
      termEnd !== "TBC" &&
      (parsed.from < termStart || parsed.to > termEnd)
    )
      log.warn(`${parsed.label} falls outside the term window. Recorded anyway; check it.`)
    holidays.push(parsed)
  }

  const bellSchedule = (
    await ask(
      await text({
        message: "Bell schedule, if you want it recorded (leave empty to skip)",
        placeholder: "P1 08:00–08:45, P2 08:55–09:40, …",
      }),
    )
  )?.trim()

  const frameworkText = (
    await ask(
      await text({
        message: "Grading framework, categories and weights (leave empty if none)",
        placeholder: "Attainment 50%, Course Skills 20%, Homework 10%, Behaviour 20%",
      }),
    )
  )?.trim()
  const framework = (frameworkText ?? "")
    .split(/[,;]+/)
    .map((part) => part.trim().match(/^(.*?)\s+(\d+(?:\.\d+)?\s*%)$/))
    .filter(Boolean)
    .map((m) => ({ name: m[1], weight: m[2].replace(/\s+/g, "") }))
  if (frameworkText && !framework.length)
    log.warn(
      'Could not split that into categories. Write it like "Attainment 50%, Homework 10%"; the calendar page can be edited later.',
    )

  const noticeRule = (
    await ask(
      await text({
        message: "Assessment notice rule, if the school has one (leave empty to skip)",
        placeholder: "Graded work is announced at least one week ahead",
      }),
    )
  )?.trim()

  const courses = []
  const count = Number(
    await ask(
      await text({
        message: "How many courses are you bringing in?",
        initialValue: "1",
        validate: (v) =>
          /^\d+$/.test(v?.trim() ?? "") && +v > 0 && +v <= 12
            ? undefined
            : "A number from 1 to 12.",
      }),
    ),
  )
  for (let i = 1; i <= count; i++) {
    const name = await ask(
      await text({
        message: `Course ${i} of ${count}: its name`,
        placeholder: "Grade 10 Biology",
        validate: (v) => (v?.trim() ? undefined : "Required."),
      }),
    )
    const code = await ask(
      await text({
        message: "Short code for filenames",
        initialValue: suggestCode(name),
        validate: (v) => {
          const t = v?.trim() ?? ""
          if (!/^[a-z0-9][a-z0-9-]{1,19}$/.test(t))
            return "Lowercase letters, digits, hyphens. 2 to 20 characters."
          if (courses.some((c) => c.code === t)) return "Already used by another course."
        },
      }),
    ).then((v) => v.trim())
    const type = await ask(
      await select({
        message: "Which shape fits it better?",
        options: [
          {
            value: "studio",
            label: "Studio",
            hint: "making and practice: art, design, workshop, lab",
          },
          { value: "seminar", label: "Seminar", hint: "discussion and reading" },
        ],
      }),
    )
    const cohort = await ask(
      await text({
        message: "Cohort",
        placeholder: "Grade 10",
        validate: (v) => (v?.trim() ? undefined : "Required. TBC is a valid answer."),
      }),
    ).then((v) => v.trim())
    const meets = (
      await ask(
        await text({
          message: "Meeting pattern (leave empty for TBC)",
          placeholder: "Mon P4 + Wed P1–2, two sessions a week",
        }),
      )
    )?.trim()
    const graded = (
      await ask(
        await text({
          message: "Graded items this term, roughly (leave empty for TBC)",
          placeholder: "4: two projects, a sketchbook check, an end-of-term piece",
        }),
      )
    )?.trim()
    const syllabus = (
      await ask(
        await text({
          message: "Exam board or external syllabus, if any (leave empty to skip)",
          placeholder: "Cambridge 9607",
        }),
      )
    )?.trim()
    courses.push({ name: name.trim(), code, type, cohort, meets: meets || "TBC", graded, syllabus })
  }

  return {
    school: school.trim(),
    spelling,
    termName: termName.trim(),
    termStart,
    termEnd,
    holidays,
    bellSchedule,
    framework,
    noticeRule,
    courses,
  }
}

// Ask where the vault should live, defaulting to a sensible spot. Returns the
// vault root (the folder that will hold CLAUDE.md, raw/, wiki/).
export async function askVaultLocation() {
  const fallback = join(homedir(), "Documents", "Courses")
  const value = await text({
    message: "Where should the vault live?",
    initialValue: fallback,
    validate: (v) => {
      if (!v?.trim()) return "Required."
      if (!v.startsWith("/")) return "Needs to be a full path, starting with /"
    },
  })
  if (isCancel(value)) {
    cancel("Setup cancelled. Nothing was changed.")
    process.exit(0)
  }
  return value.trim()
}
