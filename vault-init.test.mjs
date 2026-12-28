// Tests for the vault scaffold.
//
// The interview is driven by a human and verified by hand. What is worth
// locking down is the artifact: whatever answers a teacher gives, the folder
// the scaffold builds must be one the rest of the engine accepts. The date
// lint must be able to parse the calendar it writes, setup's course discovery
// must find the courses it creates, and no template placeholder may survive
// into a teacher's schema.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, access } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import { scaffoldVault, fill, suggestCode, parseHolidayEntry } from "./vault-init.mjs"
import { parseCalendar } from "./date-check.mjs"
import { NO_IDENTITY } from "./test-support.mjs"

const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

const gitAvailable = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
})()

// The interview's full shape, as runVaultInterview assembles it.
const answers = ({
  school = "Sample Secondary School",
  spelling = "US",
  termName = "Semester 1, 2026–27",
  termStart = "2026-09-01",
  termEnd = "2027-01-22",
  holidays = [
    { label: "National Day", from: "2026-10-01", to: "2026-10-07" },
    { label: "Sports day", from: "2026-11-06", to: "2026-11-06" },
  ],
  bellSchedule = "P1 08:00–08:45, P2 08:55–09:40",
  framework = [
    { name: "Attainment", weight: "50%" },
    { name: "Homework", weight: "10%" },
  ],
  noticeRule = "Graded work is announced at least one week ahead",
  courses = [
    {
      name: "Studio Art",
      code: "artdes",
      type: "studio",
      cohort: "Grade 10",
      meets: "Wed P1–2",
      graded: "4 this term",
      syllabus: "",
    },
    {
      name: "Ways of Seeing",
      code: "wos",
      type: "seminar",
      cohort: "Grade 11",
      meets: "Fri P6",
      graded: "",
      syllabus: "Cambridge 9607",
    },
  ],
} = {}) => ({
  school,
  spelling,
  termName,
  termStart,
  termEnd,
  holidays,
  bellSchedule,
  framework,
  noticeRule,
  courses,
})

const scaffold = async (a = answers(), opts = { git: false }) => {
  const root = await mkdtemp(join(tmpdir(), "vault-"))
  const result = await scaffoldVault(join(root, "Courses"), a, opts)
  return { root: join(root, "Courses"), result }
}

test("the scaffold builds the tree the engine expects", async () => {
  const { root } = await scaffold()
  for (const rel of [
    "CLAUDE.md",
    "AGENTS.md",
    ".gitignore",
    "raw/shared/.gitkeep",
    "raw/artdes/resources/.gitkeep",
    "raw/artdes/prior-plans/.gitkeep",
    "wiki/index.md",
    "wiki/log.md",
    "wiki/shared/academic-calendar.md",
    "wiki/classes/artdes/artdes.md",
    "wiki/classes/artdes/lesson-plans/.gitkeep",
    "wiki/classes/artdes/assessments/artdes-s1-assessments.md",
    "wiki/classes/wos/wos.md",
    "wiki/classes/wos/assessments/wos-s1-assessments.md",
  ])
    assert.ok(await exists(join(root, rel)), `missing ${rel}`)
})

test("no template placeholder survives into any written file", async () => {
  const { root, result } = await scaffold()
  for (const rel of result.written) {
    const body = await readFile(join(root, rel), "utf8")
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(body), `${rel} kept a placeholder`)
  }
})

test("the calendar it writes is one the date lint can read back", async () => {
  const { root } = await scaffold()
  const cal = parseCalendar(await readFile(join(root, "wiki/shared/academic-calendar.md"), "utf8"))
  assert.equal(cal.termStart, "2026-09-01")
  assert.equal(cal.termEnd, "2027-01-22")
  assert.equal(cal.holidays.length, 2)
  assert.deepEqual(cal.holidays[0], { from: "2026-10-01", to: "2026-10-07", label: "National Day" })
  // A single day round-trips as from === to.
  assert.deepEqual(cal.holidays[1], { from: "2026-11-06", to: "2026-11-06", label: "Sports day" })
})

test("setup's course discovery finds what the scaffold created", async () => {
  const { root } = await scaffold()
  // findCourses reads the overview's frontmatter title and the "for <Cohort>."
  // sentence; assert both survive substitution, per template.
  const studio = await readFile(join(root, "wiki/classes/artdes/artdes.md"), "utf8")
  assert.match(studio, /^title: Studio Art$/m)
  assert.match(studio, /A studio course for Grade 10\./)
  const seminar = await readFile(join(root, "wiki/classes/wos/wos.md"), "utf8")
  assert.match(seminar, /A discussion seminar for Grade 11\./)
  assert.match(seminar, /Follows Cambridge 9607\./)
})

test("the schema carries the courses table and the spelling", async () => {
  const { root } = await scaffold()
  const schema = await readFile(join(root, "CLAUDE.md"), "utf8")
  assert.match(schema, /\| artdes \| Studio Art \| studio \| Grade 10 \| Wed P1–2 \|/)
  assert.match(schema, /US English/)
  assert.match(schema, /Sample Secondary School/)
})

test("index lists every page the scaffold wrote; log opens with init", async () => {
  const { root } = await scaffold()
  const index = await readFile(join(root, "wiki/index.md"), "utf8")
  assert.match(index, /\[\[classes\/artdes\/artdes\|Studio Art\]\]/)
  assert.match(
    index,
    /\[\[classes\/wos\/assessments\/wos-s1-assessments\|Ways of Seeing assessments\]\]/,
  )
  const log = await readFile(join(root, "wiki/log.md"), "utf8")
  assert.match(log, /^## \[\d{4}-\d\d-\d\d\] init \| Course wiki initialized$/m)
  assert.match(log, /Studio Art \(studio\), Ways of Seeing \(seminar\)/)
})

test("nothing the scaffold writes is public", async () => {
  const { root, result } = await scaffold()
  for (const rel of result.written) {
    const body = await readFile(join(root, rel), "utf8")
    assert.ok(!/^publish:\s*public\s*$/m.test(body), `${rel} was born public`)
  }
})

test("TBC term dates scaffold cleanly and parse as absent", async () => {
  const { root } = await scaffold(answers({ termStart: "TBC", termEnd: "TBC", holidays: [] }))
  const cal = parseCalendar(await readFile(join(root, "wiki/shared/academic-calendar.md"), "utf8"))
  assert.equal(cal.termStart, null)
  assert.equal(cal.termEnd, null)
  assert.equal(cal.holidays.length, 0)
})

test("an empty interview's optional answers become honest TBCs, not inventions", async () => {
  const { root } = await scaffold(
    answers({
      holidays: [],
      bellSchedule: "",
      framework: [],
      noticeRule: "",
      courses: [
        {
          name: "Biology",
          code: "bio",
          type: "studio",
          cohort: "TBC",
          meets: "TBC",
          graded: "",
          syllabus: "",
        },
      ],
    }),
  )
  const calendar = await readFile(join(root, "wiki/shared/academic-calendar.md"), "utf8")
  assert.match(calendar, /TBC — not recorded at setup/)
  const overview = await readFile(join(root, "wiki/classes/bio/bio.md"), "utf8")
  assert.match(overview, /TBC — see the register/)
  assert.ok(!/Follows/.test(overview))
})

test("it refuses to scaffold over an existing vault", async () => {
  const { root } = await scaffold()
  await assert.rejects(() => scaffoldVault(root, answers()), /already holds a vault/)
})

test(
  "with git available, the vault's birth is its first commit",
  { skip: !gitAvailable },
  async () => {
    const { root, result } = await scaffold(answers(), { git: true })
    assert.equal(result.versioned, true)
    const subject = execFileSync("git", ["log", "-1", "--format=%s"], { cwd: root })
      .toString()
      .trim()
    assert.equal(subject, "chore: initialize course wiki")
    const status = execFileSync("git", ["status", "--porcelain"], { cwd: root }).toString().trim()
    assert.equal(status, "", "the first commit left files behind")
  },
)

test("a git that has never been told a name still gets that first commit", async (t) => {
  if (!gitAvailable) return t.skip("no git")
  const before = { ...process.env }
  t.after(() => {
    for (const k of Object.keys(NO_IDENTITY)) delete process.env[k]
    Object.assign(process.env, before)
  })
  Object.assign(process.env, NO_IDENTITY)
  const { root, result } = await scaffold(answers(), { git: true })
  assert.equal(result.versioned, true)
  // A stand-in for this commit only: later ones are the teacher's own.
  assert.throws(() => execFileSync("git", ["config", "user.name"], { cwd: root, stdio: "ignore" }))
})

test("fill refuses a placeholder it has no value for", () => {
  assert.throws(() => fill("Hello {{WHO}}", {}), /No value for placeholder \{\{WHO\}\}/)
  assert.equal(fill("Hello {{WHO}} ", { WHO: "there" }), "Hello there")
})

test("suggestCode: initials for phrases, the word itself for one word", () => {
  assert.equal(suggestCode("Ways of Seeing"), "wos")
  assert.equal(suggestCode("Biology"), "biology")
  assert.equal(suggestCode("AP Art History"), "aah")
  assert.equal(suggestCode(""), "")
})

test("parseHolidayEntry reads ranges and single days, rejects the rest", () => {
  assert.deepEqual(parseHolidayEntry("National Day 2026-10-01..2026-10-07"), {
    label: "National Day",
    from: "2026-10-01",
    to: "2026-10-07",
  })
  assert.deepEqual(parseHolidayEntry("Sports day 2026-11-06"), {
    label: "Sports day",
    from: "2026-11-06",
    to: "2026-11-06",
  })
  assert.equal(parseHolidayEntry("sometime in October"), null)
  assert.equal(parseHolidayEntry("Backwards 2026-10-07..2026-10-01"), null)
})
