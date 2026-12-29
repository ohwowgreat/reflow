// calendar-page.mjs — the school's dates, as the vault's calendar page holds them.
//
// That page keeps them twice: in its frontmatter, where the date lint reads
// them, and in tables below, where people and the AI do. The app's page editor
// leaves frontmatter alone, so a teacher who said "not announced yet" at setup
// had no way to fill the dates in without a text editor. This changes both
// places together, and only where it can see exactly what it is replacing.

import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { nameProblem, today } from "./course-pages.mjs"
import { parseCalendar } from "./date-check.mjs"
import { UserError } from "./user-error.mjs"

export const isDate = (v) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(v ?? "")) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v)
}

const span = (h, dots) => `${h.from}${h.to !== h.from ? dots + h.to : ""}`

// Quoted where YAML would otherwise read a label's colon or # as its own.
export const holidayLines = (holidays) =>
  holidays
    .map((h) => `${span(h, "..")} ${h.label}`)
    .map((line) => `  - ${/: | #|:$/.test(line) ? `"${line}"` : line}`)
    .join("\n")

export const holidayTable = (holidays) =>
  holidays.length
    ? ["| Holiday | Dates |", "|---|---|"]
        .concat(holidays.map((h) => `| ${h.label} | ${span(h, " .. ")} |`))
        .join("\n")
    : "None recorded at setup. Record new ones here and in the frontmatter as the school announces them."

const oneLine = (v) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()

// What a form sent, checked: {termName, termStart, termEnd, holidays}. A date
// left empty is one the school has not announced, never one to guess.
export function readDates(input) {
  const date = (value, what) => {
    const v = oneLine(value)
    if (v && !isDate(v)) throw new UserError(`${what} is not a date.`)
    return v || null
  }
  const termName = oneLine(input.termName)
  if (nameProblem(termName)) throw new UserError(`Term name: ${nameProblem(termName)}`)
  const termStart = date(input.termStart, "The first day of term")
  const termEnd = date(input.termEnd, "The last day of term")
  if (termStart && termEnd && termEnd < termStart)
    throw new UserError("The last day of term is before the first.")
  const holidays = []
  for (const h of Array.isArray(input.holidays) ? input.holidays : []) {
    const label = oneLine(h?.label)
    const from = date(h?.from, `The first day of ${label || "a holiday"}`)
    const to = date(h?.to, `The last day of ${label || "a holiday"}`) ?? from
    if (!label && !from && !to) continue // a row left empty
    if (!from) throw new UserError(`${label || "A holiday"} needs its first day.`)
    if (nameProblem(label)) throw new UserError(`${label}: ${nameProblem(label)}`)
    if (to < from) throw new UserError(`${label || "A holiday"} ends before it starts.`)
    holidays.push({ label: label || "holiday", from, to })
  }
  holidays.sort((a, b) => a.from.localeCompare(b.from))
  return { termName, termStart, termEnd, holidays }
}

const versionOf = (raw) => createHash("sha256").update(raw).digest("hex").slice(0, 16)
const TERM_ROW = /^\|\s*Term\s*\|\s*(.+?)\s*\|[ \t]*$/m

export async function readDatesPage(file) {
  const raw = await readFile(file, "utf8").catch((err) => {
    if (err.code !== "ENOENT") throw err
    return null
  })
  if (raw === null) return null
  const { termStart, termEnd, holidays } = parseCalendar(raw)
  const termName = raw.replace(/\r\n/g, "\n").match(TERM_ROW)?.[1] ?? ""
  return { termName, termStart, termEnd, holidays, version: versionOf(raw) }
}

// Returns {missed}: what could not be brought into line further down the page,
// because the teacher has rearranged it. The frontmatter is always right.
export async function saveDates(file, input, version) {
  const next = readDates(input)
  const raw = await readFile(file, "utf8").catch(() => null)
  if (raw === null) throw new UserError("Your folder has no calendar page to change.", 404)
  if (versionOf(raw) !== version)
    throw new UserError(
      "Your calendar page changed after this was opened. Nothing was saved. Open Settings again.",
      409,
    )
  const text = raw.replace(/\r\n/g, "\n")
  const fence = text.match(/^---\n([\s\S]*?)\n---(?=\n|$)/)
  if (!fence)
    throw new UserError(
      "Your calendar page has no settings block (---) at the top, so it was left alone.",
    )
  let fm = fence[1]
  let body = text.slice(fence[0].length)

  const old = fm.match(/^holidays:[ \t]*(.*)((?:\n[ \t]+.*|\n[ \t]*-.*)*)/m)
  const listed = (old?.[2].match(/^\s*-/gm) ?? []).length
  const inline = old?.[1].trim()
  // Anything the date check cannot read would be dropped without a word.
  if ((inline && inline !== "[]") || listed !== parseCalendar(raw).holidays.length)
    throw new UserError(
      "The holidays on your calendar page are written in a way the app cannot change safely. Edit them on the page itself.",
    )
  const set = (key, value) => {
    const line = new RegExp(`^${key}:.*$`, "m")
    fm = line.test(fm) ? fm.replace(line, () => `${key}: ${value}`) : `${fm}\n${key}: ${value}`
  }
  set("term_start", next.termStart ?? "TBC")
  set("term_end", next.termEnd ?? "TBC")
  const list = `holidays:${next.holidays.length ? "\n" + holidayLines(next.holidays) : ""}`
  fm = old ? fm.replace(old[0], () => list) : `${fm}\n${list}`
  if (/^last_updated:/m.test(fm)) set("last_updated", today())

  const missed = []
  const put = (what, pattern, value) => {
    if (pattern.test(body)) body = body.replace(pattern, value)
    else missed.push(what)
  }
  const was = body.match(TERM_ROW)?.[1]
  if (next.termName && next.termName !== was) {
    put("the term's name", TERM_ROW, () => `| Term | ${next.termName} |`)
    // "…for Sample School, Fall 2026."
    if (was) body = body.replace(`, ${was}.`, () => `, ${next.termName}.`)
  }
  const row = (name, value) =>
    put(
      `the "${name}" row`,
      new RegExp(`^\\|\\s*${name}\\s*\\|.*\\|[ \\t]*$`, "m"),
      () => `| ${name} | ${value ?? "TBC"} |`,
    )
  row("First day", next.termStart)
  row("Last day", next.termEnd)
  put(
    "the holiday table",
    /(^## Holidays[^\n]*\n\n)(?:(?:\|[^\n]*(?:\n|$))+|None recorded at setup\.[^\n]*(?:\n|$))/m,
    (_, head) => `${head}${holidayTable(next.holidays)}\n`,
  )

  const out = `---\n${fm}\n---${body}`
  const check = parseCalendar(out)
  if (
    check.termStart !== next.termStart ||
    check.termEnd !== next.termEnd ||
    JSON.stringify(check.holidays.map((h) => [h.from, h.to])) !==
      JSON.stringify(next.holidays.map((h) => [h.from, h.to]))
  )
    throw new Error("The calendar did not read back as it was written, so it was not saved.")
  await writeFile(file, /\r\n/.test(raw) ? out.replace(/\n/g, "\r\n") : out)
  return { missed }
}
