// Tests for the deterministic privacy filter — the safety core.
//
// Run with: npm test
//
// Every test here asserts a property a teacher is trusting the pipeline with.
// When one fails, something that should have stayed on the teacher's machine
// is about to reach students, so treat a red test as a publish blocker rather
// than a style nit. The bias throughout is that ambiguity resolves to private.

import { test } from "node:test"
import assert from "node:assert/strict"
import {
  isPublic,
  stripTeacherNotes,
  splitPractice,
  practiceDetails,
  derefDropped,
  cleanFrontmatter,
  aliasBareLinks,
} from "./filter.mjs"
import { leakProblems } from "./reframe.mjs"
import { parseCalendar, checkPageDates } from "./date-check.mjs"

// ── The allowlist ───────────────────────────────────────────────────────────

test("isPublic: only an exact `publish: public` publishes", () => {
  // The one form that publishes.
  assert.equal(isPublic("title: X\npublish: public"), true)
  assert.equal(isPublic('publish: "public"'), true)
  assert.equal(isPublic("publish: 'public'"), true)
  assert.equal(isPublic("publish:   public   "), true)
  assert.equal(isPublic("title: X\npublish: public\ntags: [a]"), true)
})

test("isPublic: everything else fails safe to private", () => {
  for (const fm of [
    "", // no frontmatter at all
    "title: X", // no publish key
    "publish: Public", // wrong case
    "publish: publi", // typo
    "publish: publicc", // typo the other way
    "publish: true", // wrong value
    "publish: draft",
    "publish: private",
    "publish:", // empty value
    "# publish: public", // commented out
    "  publish: public", // indented, so it is a nested key, not the page's own
    "note: publish: public", // mentioned inside another value
    "the word publish: public appears mid-line",
  ]) {
    assert.equal(isPublic(fm), false, `should be private: ${JSON.stringify(fm)}`)
  }
})

// ── The teacher-notes tail ──────────────────────────────────────────────────

test("stripTeacherNotes: removes the section and everything after it", () => {
  const body = [
    "# Lesson",
    "",
    "## Overview",
    "Student text.",
    "",
    "## Teacher notes",
    "- secret rationale",
    "",
  ].join("\n")
  const out = stripTeacherNotes(body)
  assert.equal(out.stripped, true)
  assert.match(out.body, /Student text\./)
  assert.doesNotMatch(out.body, /secret rationale/)
  assert.doesNotMatch(out.body, /Teacher notes/)
})

test("stripTeacherNotes: truncates to end of file, even under later headings", () => {
  // The schema says the section is last. If a page violates that, the content
  // below must still not publish — over-stripping is the safe failure.
  const body = [
    "# Lesson",
    "",
    "## Teacher notes",
    "- private",
    "",
    "## Objectives",
    "This looked student-facing but sits below the line.",
    "",
    "## Assessment",
    "Also below the line.",
  ].join("\n")
  const out = stripTeacherNotes(body)
  assert.equal(out.stripped, true)
  assert.equal(out.headingsAfter, true, "caller should be warned about the misplaced section")
  assert.doesNotMatch(out.body, /private/)
  assert.doesNotMatch(out.body, /below the line/)
  assert.equal(out.body.trim(), "# Lesson")
})

test("stripTeacherNotes: case and spacing insensitive", () => {
  for (const heading of [
    "## Teacher notes",
    "## teacher notes",
    "##  TEACHER NOTES",
    "## Teacher Notes — misc",
  ]) {
    const out = stripTeacherNotes(`# T\n\nkeep\n\n${heading}\ndrop\n`)
    assert.equal(out.stripped, true, `should strip on: ${heading}`)
    assert.doesNotMatch(out.body, /drop/)
  }
})

test("stripTeacherNotes: near misses of the heading strip too, and are reported", () => {
  // The schema has one spelling; people have many. Each of these once
  // published the whole section verbatim.
  for (const marker of [
    "### Teacher notes",
    "# Teacher notes",
    "###### Teacher notes",
    "## Teacher's notes",
    "## Teacher’s notes",
    "## Teachers' notes",
    "## Teacher note",
    "## Teacher-notes",
    "## **Teacher notes**",
    "## 🔒 Teacher notes",
    "## Private teacher notes",
    "## Teaching notes",
    "## Notes for the teacher",
    "## Notes to teachers",
    "## Teacher only",
    "## Teacher-only: logistics",
    "> ## Teacher notes",
    "**Teacher notes**",
    "**Teacher notes:** drop",
    "__Teacher notes__",
    "Teacher notes",
    "Teacher notes:",
    "Teacher notes (private)",
    "Teacher notes\n-------------",
    "> [!note] Teacher notes",
    "> [!warning]- Teacher notes",
    "- Teacher notes: drop",
  ]) {
    const out = stripTeacherNotes(`# T\n\nkeep\n\n${marker}\ndrop\n`)
    assert.equal(out.stripped, true, `should strip on: ${marker}`)
    assert.equal(out.body, "# T\n\nkeep\n", `should leave nothing behind: ${marker}`)
    assert.ok(out.variant, `should be reported as a variant: ${marker}`)
  }
  assert.equal(stripTeacherNotes("# T\n\n## Teacher notes\nx\n").variant, null)
})

test("stripTeacherNotes: a mention in prose does not truncate the page", () => {
  for (const prose of [
    "Teacher notes are elsewhere",
    "Your teacher notes your progress each week.",
    "Bring the notes for the teacher to sign.",
    "This door is teacher only after 4pm.",
    "## Notes",
    "## Notes for the test",
    "## What a teacher does",
  ]) {
    const out = stripTeacherNotes(`# T\n\nkeep\n\n${prose}\nmore\n`)
    assert.equal(out.stripped, false, `should not strip on: ${prose}`)
  }
})

test("leakProblems: a Teacher notes mention the strip leaves behind is flagged", () => {
  for (const line of ["| Teacher notes | bring keys |", "<summary>Teacher notes</summary>"])
    assert.ok(leakProblems(line).length, `should flag: ${line}`)
  assert.deepEqual(leakProblems("Your teacher notes your progress each week."), [])
})

test("stripTeacherNotes: a page without the section is untouched", () => {
  const body = "# Lesson\n\n## Overview\nText.\n"
  const out = stripTeacherNotes(body)
  assert.equal(out.stripped, false)
  assert.equal(out.body, body)
})

// ── Links to withheld pages ─────────────────────────────────────────────────

test("derefDropped: links to unpublished pages become plain text", () => {
  const published = new Set(["classes/a/a"])
  // A link to a withheld page must not survive as a link: it would 404 and it
  // would advertise that the page exists.
  assert.equal(derefDropped("see [[classes/secret/plan]]", published), "see plan")
  assert.equal(derefDropped("see [[classes/secret/plan|the plan]]", published), "see the plan")
  // The table-escaped form too.
  assert.equal(derefDropped("| [[classes/secret/plan\\|Plan]] |", published), "| Plan |")
  // Published targets are left exactly as written.
  assert.equal(derefDropped("[[classes/a/a]]", published), "[[classes/a/a]]")
  assert.equal(derefDropped("[[classes/a/a|Course A]]", published), "[[classes/a/a|Course A]]")
})

test("derefDropped: a configured redirect retargets rather than flattens", () => {
  const published = new Set(["calendar"])
  const redirects = { "shared/school-calendar": "calendar" }
  assert.equal(
    derefDropped("[[shared/school-calendar]]", published, redirects),
    "[[calendar|school calendar]]",
  )
  // A redirect pointing at something also unpublished must not be used.
  assert.equal(derefDropped("[[shared/school-calendar]]", new Set(), redirects), "school calendar")
})

test("derefDropped: anchors resolve against the page, not the anchor", () => {
  assert.equal(
    derefDropped("[[classes/a/a#Assessment]]", new Set(["classes/a/a"])),
    "[[classes/a/a#Assessment]]",
  )
  assert.equal(derefDropped("[[secret/page#Section]]", new Set()), "page")
})

// ── Frontmatter ─────────────────────────────────────────────────────────────

test("cleanFrontmatter: strips internal keys and their indented blocks", () => {
  const fm = [
    "title: Page",
    "publish: public",
    "tags: [a, b]",
    "sources:",
    "  - raw/course/secret-file.pdf",
    "  - https://example.com",
    "term_start: 2026-09-01",
    "holidays:",
    "  - 2026-10-01..2026-10-07 National Day",
    "last_updated: 2026-08-09",
  ].join("\n")
  const out = cleanFrontmatter(fm, new Set())
  assert.match(out, /^title: Page$/m)
  assert.match(out, /^modified: 2026-08-09$/m, "last_updated is renamed for Quartz")
  for (const gone of [
    "publish",
    "tags",
    "sources",
    "raw/",
    "example.com",
    "term_start",
    "holidays",
    "National Day",
  ]) {
    assert.doesNotMatch(
      out,
      new RegExp(gone.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `${gone} must not survive`,
    )
  }
})

test("cleanFrontmatter: prunes related entries pointing at withheld pages", () => {
  const fm = ["title: P", "related:", '  - "[[classes/a/a]]"', '  - "[[classes/secret/x]]"'].join(
    "\n",
  )
  const out = cleanFrontmatter(fm, new Set(["classes/a/a"]))
  assert.match(out, /classes\/a\/a/)
  assert.doesNotMatch(out, /secret/)
})

test("cleanFrontmatter: drops `related:` entirely when every entry is pruned", () => {
  // A dangling `related:` with no value is invalid-looking YAML on the site.
  const fm = [
    "title: P",
    "related:",
    '  - "[[classes/secret/x]]"',
    "last_updated: 2026-08-09",
  ].join("\n")
  const out = cleanFrontmatter(fm, new Set())
  assert.doesNotMatch(out, /^related:/m)
  assert.match(out, /^title: P$/m)
  assert.match(out, /^modified:/m)
})

test("cleanFrontmatter: a key named like a dropped one is not dropped", () => {
  const fm = "title: P\ntagsxyz: keep\npublished_note: keep\n"
  const out = cleanFrontmatter(fm, new Set())
  assert.match(out, /tagsxyz: keep/)
  assert.match(out, /published_note: keep/)
})

// ── Practice sections ───────────────────────────────────────────────────────

test("splitPractice: lifts the section out so it never reaches the model", () => {
  const body =
    "# L\n\n## Overview\nText.\n\n## Practice\n\n**1.** Q\n\n> **Answer:** A\n\n## Teacher notes\nx\n"
  const { body: rest, practice } = splitPractice(body)
  assert.doesNotMatch(rest, /Practice/)
  assert.doesNotMatch(rest, /Answer/)
  assert.match(practice, /## Practice/)
  assert.match(practice, /\*\*Answer:\*\* A/)
  assert.match(rest, /## Teacher notes/, "the following section stays in the body")
})

test("practiceDetails: answers become tap-to-reveal with blank lines intact", () => {
  const out = practiceDetails("**1.** Q\n\n> **Answer:** The answer.\n")
  assert.match(out, /<details class="reveal"><summary>Show answer<\/summary>/)
  // The blank lines are load-bearing: without them the answer ships as literal
  // text inside a raw HTML block instead of being parsed as markdown.
  assert.match(out, /<\/summary>\n\nThe answer\.\n\n<\/details>/)
  // A non-answer blockquote is left alone.
  assert.equal(practiceDetails("> just a quote\n"), "> just a quote\n")
})

// ── Link aliasing ───────────────────────────────────────────────────────────

test("aliasBareLinks: bare links gain their target's title, tables untouched", () => {
  const titles = new Map([["shared/academic-calendar", "Academic Calendar"]])
  assert.equal(
    aliasBareLinks("See [[shared/academic-calendar]].", titles),
    "See [[shared/academic-calendar|Academic Calendar]].",
  )
  // A row containing a pipe must not be rewritten: a raw "|" breaks the table.
  const row = "| Term | [[shared/academic-calendar]] |"
  assert.equal(aliasBareLinks(row, titles), row)
  // An already-aliased link keeps its alias.
  assert.equal(
    aliasBareLinks("[[shared/academic-calendar|cal]]", titles),
    "[[shared/academic-calendar|cal]]",
  )
})

// ── Leak tripwires ──────────────────────────────────────────────────────────

test("leakProblems: catches teacher-voice fragments in model output", () => {
  for (const phrase of [
    "This vault records the plan.",
    "See raw/course/file.pdf.",
    "Ingest the new source.",
    "Marked PROPOSED for now.",
    "The date is TBC.",
    "This is a teacher-facing page.",
    "asked the human to confirm",
    "lesson docs still to write",
  ]) {
    assert.ok(leakProblems(phrase).length > 0, `should trip on: ${phrase}`)
  }
})

test("leakProblems: ordinary student prose passes clean", () => {
  for (const phrase of [
    "Bring your sketchbook on Wednesday.",
    "You submit five drawings on Wed 2026-09-23.",
    "Value is the lightness or darkness of a mark.",
    "The human figure is drawn from observation.", // must not trip the-human rules
    "Raw materials are listed below.", // "raw" without the path form
  ]) {
    assert.deepEqual(leakProblems(phrase), [], `should be clean: ${phrase}`)
  }
})

test("leakProblems: biology may ingest things, planning may not", () => {
  for (const phrase of [
    "Food is ingested through the mouth.",
    "Macrophages ingest bacteria.",
    "Ingestion is the first stage of digestion.",
    "Animals ingest a source of energy.",
    "Compare the mass ingested with the mass absorbed.",
  ])
    assert.deepEqual(leakProblems(phrase), [], `should be clean: ${phrase}`)
  for (const phrase of [
    "Drawn from the unit spreadsheet, ingested in August.",
    "Ingested 2026-08-09 from the department.",
    "Ingested: the syllabus.",
    "The reading list is not yet ingested.",
    "Updated on the next ingest.",
    "Re-ingest when the office replies.",
    "Ingest the revised official calendar.",
  ])
    assert.ok(leakProblems(phrase).length > 0, `should trip on: ${phrase}`)
})

test("leakProblems: allowed phrases are exempt, and only those", () => {
  assert.deepEqual(leakProblems("TBC is a bacterial infection.", [], ["tbc"]), [])
  // The narrower the phrase, the more the tripwire still covers.
  const page = "TBC treatment lasts six months. The exam date is TBC."
  assert.equal(leakProblems(page, [], ["TBC treatment"]).length, 1)
  assert.deepEqual(leakProblems("TBC treatment lasts six months.", [], ["TBC treatment"]), [])
  // Whole words only, and other markers keep working.
  assert.equal(leakProblems("This vault is TBC.", [], ["TB", "", "is"]).length, 2)
  // An allowed phrase also wins over a marker the config added.
  assert.deepEqual(leakProblems("Meet in Room B12.", ["B12"], ["Room B12"]), [])
})

test("leakProblems: config-supplied markers are matched literally", () => {
  assert.ok(leakProblems("Per Room B12 policy.", ["Room B12"]).length > 0)
  assert.deepEqual(leakProblems("Per Room B13 policy.", ["Room B12"]), [])
  // A marker with regex metacharacters must not blow up or over-match.
  assert.deepEqual(leakProblems("plain text", ["a.b*c"]), [])
  assert.ok(leakProblems("literal a.b*c here", ["a.b*c"]).length > 0)
})

// ── The date lint ───────────────────────────────────────────────────────────

const CAL = parseCalendar(
  [
    "---",
    "title: Cal",
    "term_start: 2026-09-01",
    "term_end: 2027-01-22",
    "holidays:",
    "  - 2026-10-01..2026-10-07 National Day",
    "  - 2026-12-25 Christmas",
    "---",
    "# Cal",
  ].join("\n"),
)

test("parseCalendar: reads the machine-readable fields", () => {
  assert.equal(CAL.termStart, "2026-09-01")
  assert.equal(CAL.termEnd, "2027-01-22")
  assert.equal(CAL.holidays.length, 2)
  assert.deepEqual(CAL.holidays[0], { from: "2026-10-01", to: "2026-10-07", label: "National Day" })
  assert.deepEqual(CAL.holidays[1], { from: "2026-12-25", to: "2026-12-25", label: "Christmas" })
})

test("date lint: a weekday that contradicts its date is caught", () => {
  // 2026-09-10 is a Thursday. This is the signature of a hallucinated date.
  const f = checkPageDates("l.md", "| Dates | Wed 2026-09-10 |\n", CAL)
  assert.equal(f.length, 1)
  assert.match(f[0], /says Wed but 2026-09-10 is a Thu/)
  // The correct weekday passes.
  assert.deepEqual(checkPageDates("l.md", "| Dates | Thu 2026-09-10 |\n", CAL), [])
})

test("date lint: dates outside the term are caught", () => {
  assert.match(checkPageDates("l.md", "Meets 2027-03-10.\n", CAL)[0], /outside the term/)
  assert.match(checkPageDates("l.md", "Meets 2026-08-01.\n", CAL)[0], /outside the term/)
  assert.deepEqual(checkPageDates("l.md", "Meets 2026-09-02.\n", CAL), [])
})

test("date lint: dates on declared holidays are caught, unless the line is about the break", () => {
  assert.match(checkPageDates("l.md", "Session on 2026-10-05.\n", CAL)[0], /National Day/)
  assert.match(checkPageDates("l.md", "Session on 2026-12-25.\n", CAL)[0], /Christmas/)
  // A line that is explicitly about the break may carry its dates.
  assert.deepEqual(checkPageDates("l.md", "No class 2026-10-05, National Day holiday.\n", CAL), [])
  assert.deepEqual(checkPageDates("l.md", "Winter break runs to 2026-12-25.\n", CAL), [])
})

test("date lint: short forms resolve into the term year", () => {
  // "09-09" with a Sep-to-Jan term means 2026-09-09, a Wednesday.
  assert.deepEqual(checkPageDates("l.md", "| Dates | Wed 09-09 |\n", CAL), [])
  assert.match(checkPageDates("l.md", "| Dates | Thu 09-09 |\n", CAL)[0], /is a Wed/)
  // A January short date belongs to the following calendar year.
  assert.deepEqual(checkPageDates("l.md", "Due Wed 01-13.\n", CAL), [])
})

const SPRING = { termStart: "2027-02-01", termEnd: "2027-06-18", holidays: [] }

test("date lint: a range of numbers is not a date", () => {
  // Read as dates in a spring term, every one of these is out of term.
  for (const line of [
    "Warm up for 10-15 minutes.",
    "- 10-15 minutes: warm-up",
    "10-12 more minutes",
    "Write 10-15 well-chosen words.",
    "Make 10-20 sketches.",
    "10-15% of the grade",
    "Read pp. 10-12.",
    "Pages 11-14 and chapters 10-12.",
    "For ages 11-12.",
    "Weeks 10-12: portfolio",
    "Grades 10-12",
    "Allow about 10-15 for this.",
    "Groups of 10-15 students.",
    "A 05-10 minute critique",
  ])
    assert.deepEqual(checkPageDates("l.md", line, SPRING), [], line)
})

test("date lint: a short date is still a date, whatever follows it", () => {
  for (const line of [
    "Due 10-15.",
    "| Dates | 10-15 |",
    "- 10-15 Critique",
    "- 10-15 students present",
    "On 10-15 students present.",
    "Session of 10-15 and after.",
    "The week of 10-15",
    "Thu 10-15 minutes are taken by the class rep.",
    "Due 08-09",
    "Pages due 12-11.",
  ])
    assert.equal(checkPageDates("l.md", line, SPRING).length > 0, true, line)
})

test("date lint: quoted lines are exempt", () => {
  // Source quotations stay verbatim and may legitimately carry old dates.
  assert.deepEqual(checkPageDates("l.md", "> The paper was set on Wed 2026-09-10.\n", CAL), [])
})

test("date lint: a dated page with no calendar authority blocks", () => {
  // Without term_start/term_end nothing can be checked, so publishing dated
  // pages would be unverified. That is itself a blocking condition.
  const empty = parseCalendar("---\ntitle: Cal\n---\n")
  const f = checkPageDates("l.md", "Meets 2026-09-02.\n", empty)
  assert.equal(f.length, 1)
  assert.match(f[0], /no term_start\/term_end/)
  // A page with no dates at all is fine either way.
  assert.deepEqual(checkPageDates("l.md", "No dates here.\n", empty), [])
})

test("date lint: a clean page produces no findings", () => {
  const page = [
    "| Dates | Wed 2026-09-09 |",
    "You submit on Wed 2026-09-23.",
    "The term ends 2027-01-22.",
  ].join("\n")
  assert.deepEqual(checkPageDates("l.md", page, CAL), [])
})
