// date-check.mjs — the blocking date lint.
//
// Dates in a vault are prose, written wherever a page needs them, so nothing
// propagates a change — and a model drafting plans can write a confidently
// wrong date. This lint makes both failures loud before anything publishes.
// It is BLOCKING: sync.mjs runs it on the filtered, about-to-publish pages and
// refuses to write content/ while findings exist (DATECHECK=warn downgrades to
// advisory for a deliberate override).
//
// The authority is the vault's academic calendar page (config: calendarPage,
// default shared/academic-calendar.md), whose frontmatter carries
// machine-readable `term_start`, `term_end`, and `holidays` (single dates or
// `YYYY-MM-DD..YYYY-MM-DD` ranges, optionally followed by a label).
//
// Three checks, all deterministic:
//   1. Weekday agreement — "Wed 2026-09-10" when that date is a Thursday is
//      the classic hallucinated-date signature.
//   2. Term window — a full or short date outside [term_start, term_end].
//      Short forms (09-09, "9 Sept") resolve to whichever candidate year puts
//      them inside the window, so only genuinely out-of-window dates fire.
//   3. Holidays — a date on a declared no-class day, unless the line is
//      *about* the break (mentions holiday/break/no class).
//
// Blockquote lines are skipped everywhere: quoted sources stay verbatim.
// Also runs standalone against the whole vault (advisory, teacher-facing):
//   node date-check.mjs            # uses wiki-site.config.json
//   node date-check.mjs <wiki-dir> [calendar-rel]

import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { isMain, toRel } from "./paths.mjs"

const MONTHS = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
}
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const DAY_NUM = {
  sun: 0,
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6,
}

// ── Calendar authority ──────────────────────────────────────────────────────

// Parse term_start / term_end / holidays out of the calendar page's
// frontmatter. Returns { termStart, termEnd, holidays: [{from,to,label}] };
// termStart/termEnd are null when missing or TBC.
export function parseCalendar(raw) {
  const text = raw.replace(/\r\n/g, "\n")
  const fm = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ""
  const date = (key) =>
    fm.match(new RegExp(`^${key}:\\s*"?(\\d{4}-\\d\\d-\\d\\d)"?\\s*$`, "m"))?.[1] ?? null
  const holidays = []
  const block = fm.match(/^holidays:\s*\n((?:\s+-\s+.*\n?)*)/m)?.[1] ?? ""
  for (const line of block.split("\n")) {
    const item = line.match(/^\s+-\s+["']?(.*?)["']?\s*$/)?.[1]
    if (!item) continue
    const m = item.match(/^(\d{4}-\d\d-\d\d)(?:\.\.(\d{4}-\d\d-\d\d))?(?:\s+(.*))?$/)
    if (m) holidays.push({ from: m[1], to: m[2] ?? m[1], label: m[3] ?? "holiday" })
  }
  return { termStart: date("term_start"), termEnd: date("term_end"), holidays }
}

export async function loadCalendar(vaultWiki, calendarRel) {
  try {
    return parseCalendar(await readFile(join(vaultWiki, calendarRel), "utf8"))
  } catch {
    return { termStart: null, termEnd: null, holidays: [] }
  }
}

// ── Date extraction ─────────────────────────────────────────────────────────

const pad = (n) => String(n).padStart(2, "0")
const valid = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}
const weekdayOf = (iso) => new Date(iso + "T00:00:00Z").getUTCDay()

// For short forms (month + day, no year): the candidate year that lands inside
// the term window wins; otherwise the year nearest the window. Only genuinely
// out-of-window short dates ever produce a window finding.
function resolveYear(m, d, cal) {
  const y0 = cal.termStart ? +cal.termStart.slice(0, 4) : new Date().getUTCFullYear()
  const candidates = [y0, y0 + 1, y0 - 1].filter((y) => valid(y, m, d))
  if (!candidates.length) return null
  if (cal.termStart && cal.termEnd) {
    for (const y of candidates) {
      const iso = `${y}-${pad(m)}-${pad(d)}`
      if (iso >= cal.termStart && iso <= cal.termEnd) return y
    }
  }
  return candidates[0]
}

// "10-15" is 15 October in "Due 10-15" and a quantity in "10-15 minutes". A
// quantity read as a date stops a build over nothing; a date read as a quantity
// skips the lint in silence. So this needs a reason to say quantity: a unit
// after it, or a word before it that takes numbers. Undecided stays a date.
const RANGE_UNIT = new RegExp(
  "^\\s*(?:%|°|(?:(?:more|extra|full|short|quick|small|focused|written|well-chosen)\\s+)?(?:" +
    "min(?:ute)?s?|h(?:ou)?rs?|sec(?:ond)?s?|days?|weeks?|months?|years?|percent|" +
    "words?|pages?|pp|lines?|sentences?|paragraphs?|slides?|points?|marks?|pts|" +
    "mm|cm|km|m|in|inch(?:es)?|feet|ft|px|pt|mg|kg|g|ml|times|reps|" +
    "sketches|drawings|studies|images|photos|photographs|examples|questions|problems|" +
    "exercises|items|sources|readings|quotations|quotes|cards|terms|lessons|sessions" +
    ")\\b)",
  "i",
)
// People can open a sentence that follows a date ("10-15 Students present"), so
// these count only mid-line, and not after a word that introduces a date.
const RANGE_PEOPLE = /^\s*(?:students|people|pupils|learners|participants|volunteers)\b/
const RANGE_LEAD =
  /(?:\b(?:pp?\.?|pages?|ages?|aged|grades?|years?|chapters?|ch\.|lines?|slides?|figs?\.|figures?|plates?|sections?|questions?|exercises?|problems?|items?|steps?|scenes?|verses?|levels?|weeks|lessons|sessions|periods|rooms?|nos?\.|about|around|roughly|approximately|between)|[~≈§#])\s*$/i
const DATE_LEAD = /\b(?:on|by|due|until|till|before|after|since|starting|week of)\s*:?\s*$/i

function isQuantity(line, index, text) {
  const [a, b] = text.split(/\D/)
  const before = line.slice(0, index)
  if (+a >= +b || namedWeekdayBefore(line, index) != null) return false
  const after = line.slice(index + text.length)
  if (RANGE_UNIT.test(after)) return true
  if (a[0] === "0" || b[0] === "0") return false // nobody writes "05-08 pages" bare
  if (RANGE_LEAD.test(before)) return true
  return RANGE_PEOPLE.test(after) && /\w\W*$/.test(before) && !DATE_LEAD.test(before)
}

// All dates in a line as {iso, index}.
export function datesIn(line, cal) {
  const found = []
  const seen = (y, m, d, index) => {
    if (y == null || m < 1 || m > 12 || d < 1 || d > 31 || !valid(y, m, d)) return
    found.push({ iso: `${y}-${pad(m)}-${pad(d)}`, index })
  }
  let m
  const iso = /\b(20\d\d)-(\d\d)-(\d\d)\b/g
  while ((m = iso.exec(line))) seen(+m[1], +m[2], +m[3], m.index)
  const short = /(?<!20\d\d-)(?<!\d)(\d\d)-(\d\d)\b(?!-)/g
  while ((m = short.exec(line)))
    if (!isQuantity(line, m.index, m[0]))
      seen(resolveYear(+m[1], +m[2], cal), +m[1], +m[2], m.index)
  const dayMon = /\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b/gi
  while ((m = dayMon.exec(line))) {
    const mo = MONTHS[m[2].toLowerCase()]
    seen(resolveYear(mo, +m[1], cal), mo, +m[1], m.index)
  }
  const monDay = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec) (\d{1,2})\b(?!,? 20\d\d)/gi
  while ((m = monDay.exec(line))) {
    const mo = MONTHS[m[1].toLowerCase()]
    seen(resolveYear(mo, +m[2], cal), mo, +m[2], m.index)
  }
  return found
}

// A weekday token directly before the date ("Wed 2026-09-09", "Tuesday, 09-09").
function namedWeekdayBefore(line, index) {
  const before = line.slice(Math.max(0, index - 14), index)
  const m = before.match(/\b(Sun|Mon|Tues?|Wed(?:nes)?|Thur?s?|Fri|Sat(?:ur)?)(?:day)?\b[.,]?\s*$/i)
  return m ? DAY_NUM[m[1].toLowerCase().slice(0, 3)] : null
}

// Lines that are *about* a break may legitimately carry its dates.
const HOLIDAY_CONTEXT = /holiday|break|no class|no-class|no lesson|closed|day off/i

// ── The check ───────────────────────────────────────────────────────────────

// One page body against the calendar. Returns human-readable findings.
export function checkPageDates(rel, body, cal) {
  const findings = []
  const seenFindings = new Set()
  const add = (f) => {
    if (!seenFindings.has(f)) {
      seenFindings.add(f)
      findings.push(f)
    }
  }
  let dated = false
  for (const line of body.split("\n")) {
    if (/^\s*>/.test(line)) continue // quoted sources stay verbatim
    const dates = datesIn(line, cal)
    if (dates.length) dated = true
    for (const d of dates) {
      const clip = line.trim().slice(0, 60)
      const named = namedWeekdayBefore(line, d.index)
      if (named != null && named !== weekdayOf(d.iso))
        add(
          `date check: ${rel} — "${clip}" says ${DAYS[named]} but ${d.iso} is a ${DAYS[weekdayOf(d.iso)]}`,
        )
      if (cal.termStart && cal.termEnd && (d.iso < cal.termStart || d.iso > cal.termEnd))
        add(
          `date check: ${rel} — ${d.iso} is outside the term (${cal.termStart} → ${cal.termEnd}): "${clip}"`,
        )
      if (!HOLIDAY_CONTEXT.test(line))
        for (const h of cal.holidays)
          if (d.iso >= h.from && d.iso <= h.to)
            add(
              `date check: ${rel} — ${d.iso} lands on ${h.label} (${h.from}${h.to !== h.from ? `..${h.to}` : ""}): "${clip}"`,
            )
    }
  }
  // A dated page with no calendar authority at all cannot be checked — that is
  // itself a blocking condition for a publish, not something to wave through.
  if (dated && !(cal.termStart && cal.termEnd))
    add(
      `date check: ${rel} carries dates but the calendar page has no term_start/term_end to check them against`,
    )
  return findings
}

// Every published page (array of {rel, body}) against the calendar.
export function checkPublishedDates(pages, cal) {
  return pages.flatMap((p) => checkPageDates(p.rel, p.body, cal))
}

// ── The rewrite against its source ──────────────────────────────────────────
//
// The lint above runs before the model, so on its own it vouches for dates the
// model is then free to change. This closes that: every date in a rewrite must
// already be in the page it was rewritten from. The source passed the lint, so
// a date that is in it needs no second opinion, and one that is not was
// changed or invented.
//
// The two sides are read differently on purpose. A rewrite may respell a date
// ("Wed 2026-09-09" as "Wednesday, September 9") or unfold a range ("Sept
// 8-10"), and flagging those would cost the page its rewrite for nothing. So
// the source is read generously and the output strictly.

const MONTH_WORD =
  "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|" +
  "Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b\\.?"
const DAY = "\\d{1,2}(?:st|nd|rd|th)?"
const DAY_LIST = `${DAY}(?:\\s*(?:[-–—,/&]|and|to|or)\\s*${DAY}\\b)*`
const YEAR = "(?:,?\\s+((?:1\\d|20)\\d\\d)\\b)?"
const monthOf = (word) => MONTHS[word.toLowerCase().slice(0, 3)]

// Every date in the text as {month, day, year|null, index}. `generous` also
// reads day lists, en-dash and slash forms, and lowercase month names.
function looseDates(text, generous) {
  const found = []
  const add = (month, day, year, index) => {
    if (month >= 1 && month <= 12 && day >= 1 && valid(year ? +year : 2024, month, day))
      found.push({ month, day, year: year ? +year : null, index })
  }
  for (const m of text.matchAll(/\b(\d{4})-(\d\d)-(\d\d)\b/g)) add(+m[2], +m[3], m[1], m.index)
  const dash = generous ? /(?<![\d-])(\d\d)[-–](\d\d)\b(?!-)/g : /(?<![\d-])(\d\d)-(\d\d)\b(?!-)/g
  for (const m of text.matchAll(dash)) {
    const from = text.lastIndexOf("\n", m.index) + 1
    const line = text.slice(from).split("\n", 1)[0]
    if (generous || !isQuantity(line, m.index - from, m[0])) add(+m[1], +m[2], null, m.index)
  }
  if (generous)
    for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) {
      add(+m[1], +m[2], null, m.index)
      add(+m[2], +m[1], null, m.index)
    }
  const days = generous ? DAY_LIST : DAY
  const flags = generous ? "gi" : "g"
  for (const [re, monthAt, daysAt] of [
    [new RegExp(`\\b(${days})(?:\\s+of)?\\s+${MONTH_WORD}${YEAR}`, flags), 2, 1],
    [new RegExp(`\\b${MONTH_WORD}\\s+(${days})\\b(?!\\d)${YEAR}`, flags), 1, 2],
  ])
    for (const m of text.matchAll(re))
      for (const d of m[daysAt].match(/\d+/g)) add(monthOf(m[monthAt]), +d, m[3], m.index)
  return found
}

const namedDay = (text, index) =>
  namedWeekdayBefore(text.slice(text.lastIndexOf("\n", index - 1) + 1, index), index)

// Dates in `output` that `source` does not support, as human-readable problems.
export function rewriteDateProblems(source, output, cal) {
  const key = (d) => `${d.month}-${d.day}`
  const years = new Map()
  const weekdays = new Set()
  for (const d of looseDates(source, true)) {
    if (!years.has(key(d))) years.set(key(d), new Set())
    years.get(key(d)).add(d.year)
    weekdays.add(`${key(d)} ${namedDay(source, d.index)}`)
  }

  const problems = new Set()
  for (const d of looseDates(output, false)) {
    const label = `${d.year ? d.year + "-" : ""}${pad(d.month)}-${pad(d.day)}`
    const known = years.get(key(d))
    if (!known) {
      problems.add(`date not in the source page: ${label}`)
      continue
    }
    // The same day in a year the source contradicts. A source that gives no
    // year for it leaves the question to the term.
    const stated = [...known].filter(Boolean)
    if (d.year && stated.length && !stated.includes(d.year)) {
      problems.add(`date not in the source page: ${label} (the source says ${stated.join(", ")})`)
      continue
    }
    // A weekday is only news if the source did not already pair it with this
    // date; copying the page faithfully is never the rewrite's mistake.
    const named = namedDay(output, d.index)
    if (named == null || weekdays.has(`${key(d)} ${named}`)) continue
    const year =
      d.year ??
      (stated.length === 1 ? stated[0] : null) ??
      (cal?.termStart ? resolveYear(d.month, d.day, cal) : null)
    if (!year) continue
    const actual = weekdayOf(`${year}-${pad(d.month)}-${pad(d.day)}`)
    if (actual !== named)
      problems.add(`wrong weekday: ${label} is a ${DAYS[actual]}, not a ${DAYS[named]}`)
  }
  return [...problems]
}

// ── Standalone vault lint (advisory, checks every page) ─────────────────────

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(full)))
    else if (entry.name.endsWith(".md")) out.push(full)
  }
  return out
}

if (isMain(import.meta.url)) {
  let wiki = process.argv[2]
  let calendarRel = process.argv[3]
  if (!wiki) {
    const { loadConfig } = await import("./config.mjs")
    const cfg = await loadConfig()
    wiki = cfg.vault
    calendarRel ??= cfg.calendarPage
  }
  calendarRel ??= "shared/academic-calendar.md"
  const cal = await loadCalendar(wiki, calendarRel)
  if (!cal.termStart)
    console.log(`date check: ${calendarRel} has no term_start — window checks off`)
  let count = 0
  for (const file of await walk(wiki)) {
    const rel = toRel(wiki, file)
    if (rel === calendarRel) continue
    const findings = checkPageDates(rel, await readFile(file, "utf8"), cal)
    for (const f of findings) console.log(f)
    count += findings.length
  }
  console.log(`date check: ${count} finding(s) across the vault`)
}
