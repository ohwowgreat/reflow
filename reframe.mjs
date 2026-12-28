// reframe.mjs — the student-voice rewrite stage of sync.mjs.
//
// The deterministic filter in sync.mjs is the privacy gate: withheld pages and
// the stripped `## Teacher notes` tails never reach this module, and that must
// stay true — the model here handles *tone*, never *secrecy*. What arrives is
// already safe to publish but still written in the vault's teacher/planning
// voice. Each page body is rewritten into the version that belongs on a
// student site, via the provider configured in wiki-site.config.json
// (Anthropic or any OpenAI-compatible endpoint — see providers.mjs).
//
// Results are cached in reframe-cache.json keyed by a hash of (provider,
// model, prompt version, spelling, filtered body), so a sync only re-rewrites
// pages whose filtered text actually changed. The cache is committed alongside
// content/ — a fresh clone reuses it, and the git diff of content/ stays the
// review surface for every rewrite before it is pushed.

import { createHash } from "node:crypto"
import { readFile, writeFile, appendFile } from "node:fs/promises"
import { makeCaller, providerId, ProviderError } from "./providers.mjs"
import { rewriteDateProblems } from "./date-check.mjs"

// Bump when the SYSTEM prompt changes — invalidates every cache entry, forcing
// a full re-run on the next sync.
export const PROMPT_VERSION = 2

const CONCURRENCY = 4

const SPELLING_LINE = {
  US: "US spelling throughout (color, modeled, analyze, catalog), except inside verbatim quotations and official names, which keep their own spelling.",
  UK: "UK spelling throughout (colour, modelled, analyse, catalogue), except inside verbatim quotations and official names, which keep their own spelling.",
}

const buildSystem = (
  spelling,
) => `You rewrite one page of a teacher's internal course-planning wiki into the version that belongs on the student-facing course website. The readers are that teacher's own students; many may read English as a second language: write plainly and directly, addressing the student as "you" where natural, or describing the course neutrally.

House voice, on every page:
- Short sentences. Plain words. Prefer the everyday word, except for course vocabulary, which must appear by its exact name.
- Never write an em dash (—) in prose. Use a comma, a colon, or a new sentence instead. Hyphens in compound words and en dashes inside ranges (pp. 2–15, 2026–27) are fine, and em dashes inside tables are part of the data and stay.
- Never write an exclamation mark.
- ${SPELLING_LINE[spelling] ?? SPELLING_LINE.US}
- When the page teaches or uses a named concept, term, thinker, or mechanism, state the name explicitly, bold at its first definition. Never gesture at an idea ("the concept from last week") without naming it.

Keep every fact a student can act on, exactly as stated: dates, weekdays, times, week numbers, assessment codes and names, formats, word counts, grading scales and weights, submission requirements, session-by-session content, unit structure, readings, and policies. Never invent anything: no new dates, requirements, links, or facts — and no encouragement, cheerleading, or filler the source does not contain.

Remove everything that serves the teacher or the wiki's own maintenance rather than the student:
- planning status: "lesson docs still to write", "TBC", "PROPOSED", open items, what is missing or undecided in the planning
- source-file provenance: spreadsheet/PDF/workbook file names, comparisons between planning sources, "ingested", file paths, catalog and inventory notes
- authoring-process language: "the human", "confirmed", "resolved", correction history, notes about what the wiki records or fails to record
- instructions to staff or wiki maintainers: "redraw when the calendar publishes", "confirm with the office", "do not reorder units", "confirm, do not infer"
- scheduling rationale and cross-course planning comparisons that do not affect this course's students

Reframe what survives — do not merely delete. Prose written for the planner becomes information for the student: "A4 is announced on the A3 sitting day" is teacher scheduling; "you sit A4 on Wed 12-23" is student information. A warning that "a lost Wednesday costs a whole unit stage" can stay if it helps students understand why attendance matters, but strip the contingency planning around it.

When the source marks future dates as provisional or projected, keep the dates and add one plain sentence that they may shift when the school publishes the calendar for that period; drop the operational instructions around them. When the source records a genuinely unresolved question that affects students, state what is decided and note briefly that the rest will be confirmed in class — never present it as teacher deliberation.

Lesson pages — any page whose path contains "lesson-plans/" — are restructured, not just re-voiced. The source is the teacher's run-of-show; the student version is a study page with four jobs: say what the lesson is, teach what it taught, support review afterward, and show the session's shape. Output lesson pages in exactly this order:
1. The H1 line, then the breadcrumb line under it, kept as written — except that a bare lesson code used as a link alias ("L02") becomes "Lesson 02". Then "## At a glance" with its table. Keep its rows in order and keep their wording, but drop any row that describes what the teacher prepares or brings, or that names something deliberately withheld from students. "Kept as written" never overrides the teacher-only-row rule below: a row addressed to the teacher is teacher-only wherever it sits.
2. "## Overview" — one short prose paragraph, no bullets: what the lesson covers, what you produce (the deliverable, with its date), and what it feeds later. Fold the source's "Goal" into this, written to the student.
3. "## The ideas" — the heart of the page, usually its longest section. Every concept, term, distinction, mechanism, and named example the lesson teaches, restated as information to learn from directly rather than as a schedule of classroom moves: each term in bold where it is defined, a plain definition, then the example or evidence the lesson uses for it. Group with "###" subheadings when the lesson teaches more than one cluster. Everything teachable inside the source's session bullets belongs here; classroom mechanics (timings, grouping, board work, who collects what) do not.
4. "## Day by day" — one bullet per teaching day: "- **Tue 09-01.** " followed by one or two sentences saying what happens that day and any homework set. Keep every date, deadline, and homework fact. No minute counts, no materials logistics. If the lesson runs on a single day, one bullet is fine.
5. "## Assessment" — keep as the source has it (table and register link), reworded only where the voice rules require.
6. "## Review" — "Check you can:" followed by a short checklist. Each item is one sentence, starts with a verb, and names its concept or term outright. Derive the items from the source's objectives and taught content; add nothing new. This is the page's last section.
Do not output the source's "Objectives", "Goal", "How it runs", "Preparation", "Opening prompt", or "Movement" headings on lesson pages; their content is absorbed into the structure above, and no student-actionable fact may be lost in the move. Material the source marks as a spoken aside stays a brief aside at most; never promote it into a core example.

Every other page keeps its existing structure: rewrite the voice, never the shape.

Formatting rules:
- Keep the H1 title line exactly as written.
- Keep [[wikilinks]] exactly as they appear in the source — same target, same alias (one exception: lesson-code aliases in the breadcrumb line), including the [[path\\|alias]] form inside tables. Never invent a link that is not in the source. When restructuring moves a linked phrase, the link moves with it intact.
- Keep tables that carry student-facing facts; drop rows or columns that are teacher-only.
- Keep callouts (lines starting "> [!note]", "> [!important]", etc.) only where their content survives; retitle them for students if needed.
- Keep the total length the same or shorter than the source; a restructured lesson page may run slightly longer only where stating an idea plainly needs the room. Never pad.
- Output only the rewritten markdown body — no preamble, no code fences, no commentary about what you changed.`

// Teacher-voice fragments that must not survive a rewrite. Checked against the
// model's output; one corrective retry, then a loud warning. This is a
// tripwire for review, not the privacy mechanism — that is sync.mjs's
// deterministic filter. Deployments add their own markers (school-internal
// jargon, room codes, names) via "leakMarkers" in wiki-site.config.json.
const LEAK_MARKERS = [
  // "the human" is the schema's own word for the teacher who curates the
  // vault. Match only the meta senses (possessive, decision verbs, curator as
  // object), because course subject matter may legitimately discuss humans.
  /\bthe human['’]s\b/i,
  /\bthe human \d{4}-\d{2}-\d{2}/i,
  /\b(?:by|from|with|for|at|per|awaiting|asks?|asked|asking)\s+the human\b/i,
  /\bthe human\s+(?:retired|shelved|dropped|set|scoped|chose|decided|confirmed|expects?|expected|wants?|wanted|said|asked|curates?|prefers?|explicitly|has|had|later|before)\b/i,
  /\braw\//,
  // "Ingest" is what the vault does to a source file, and also what a body does
  // to food. Match it only next to the vault's sense of the word.
  /\b(?:the|an|this|each|every|next|last|first) ingest\b/i,
  /\bre-?ingest/i,
  /\b(?:not yet|newly) ingested\b/i,
  /\bingest(?:ed|ing|s)?(?::|\s+\d{4}-\d\d)/i,
  /\bingest(?:ed|ing|s)?\s+(?:[\w'’-]+\s+){0,3}(?:sources?(?!\s+of)|files?|PDFs?|spreadsheets?|workbooks?|documents?|syllabus|calendar|schedule|register|transcripts?|vault|wiki)\b/i,
  /\b(?:file|PDF|spreadsheet|workbook|document|syllabus|calendar|schedule|register|transcript|vault|wiki)s?\b[^.\n]{0,40}\bingested\b/i,
  /th[ie]s vault/i,
  /\bTBC\b/,
  /\bPROPOSED\b/,
  /confirm, do not infer/i,
  /still to write/i,
  /not yet drawn/i,
  // Audience-classifier meta-vocabulary: describes who a page is *for*, which
  // reads wrong on the student site itself.
  /student-facing/i,
  /teacher-facing/i,
  // The reserved teacher-only section is stripped before the model ever sees
  // the page. A mention that is still here is either the model's invention or a
  // shape the strip does not cut at, such as a table row. Capitalised only:
  // "your teacher notes your progress" is ordinary prose.
  /\bTeacher(?:['’]s|s['’]?)?[ -][Nn]otes\b/,
  // Frontmatter vocabulary leaking into prose.
  /publish:\s*public/i,
]

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// The leak tripwire, callable on a page the model never saw. sync.mjs runs it
// over every skipReframe page: skipping the rewrite must not also skip the
// check, or "this page is already in student voice" becomes an unverified
// claim that publishes teacher prose verbatim.
//
// `allowPhrases` is the way out when a marker is real course vocabulary. The
// phrases are blanked before the scan, as whole words, so allowing "TBC
// treatment" still leaves a stray "TBC" to be caught.
export function leakProblems(body, extraMarkers = [], allowPhrases = []) {
  for (const phrase of allowPhrases)
    if (phrase.trim())
      body = body.replace(
        new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(phrase.trim())}(?![\\p{L}\\p{N}])`, "giu"),
        " ",
      )
  const problems = []
  const markers = [...LEAK_MARKERS, ...extraMarkers.map((s) => new RegExp(escapeRe(s), "i"))]
  for (const marker of markers) {
    const hit = body.match(marker)
    if (hit) problems.push(`teacher-voice fragment: "${hit[0]}"`)
  }
  return problems
}

export const ALLOW_HINT =
  'If that wording is real course content, add it to "allowPhrases" in wiki-site.config.json.'

// Wikilink targets, for the invented-link check. `\\` excluded so the
// table-escaped [[path\|alias]] form yields just the path; `#` drops anchors.
const linkTargets = (text) =>
  new Set([...text.matchAll(/\[\[([^\]|#\\]+)/g)].map((m) => m[1].trim()))

function problemsIn(source, output) {
  const problems = []
  if (!output.trim()) problems.push("the rewrite is empty")
  const allowed = linkTargets(source)
  for (const target of linkTargets(output)) {
    if (!allowed.has(target)) problems.push(`invented wikilink target: [[${target}]]`)
  }
  // Style tripwires: the site voice bans em dashes and exclamation marks in
  // prose. Scoped to lines the model writes as prose — headings keep their
  // vault titles, table rows may carry "—" as data, and blockquotes may quote
  // sources verbatim, so all three pass.
  let styleHits = 0
  for (const line of output.split("\n")) {
    if (styleHits >= 5) break
    if (/^\s*[#>]/.test(line) || line.includes("|")) continue
    const clip = `"${line.trim().slice(0, 80)}"`
    if (line.includes("—")) {
      problems.push(`em dash in prose (use a comma, colon, or new sentence): ${clip}`)
      styleHits++
    } else if (line.replaceAll("![", "").includes("!")) {
      problems.push(`exclamation mark in prose: ${clip}`)
      styleHits++
    }
  }
  return problems
}

async function loadCache(path) {
  try {
    const cache = JSON.parse(await readFile(path, "utf8"))
    if (cache && typeof cache.pages === "object") return cache
  } catch {
    /* no cache yet, or unreadable — start fresh */
  }
  return { version: 1, pages: {} }
}

// Bounded-concurrency map that preserves order.
async function pool(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return results
}

function defaultCall(provider, system, onUsage) {
  const call = makeCaller(provider)
  return async (rel, body, fixNote) => {
    let user = `Page path: ${rel}\n\n<page>\n${body}\n</page>`
    if (fixNote) {
      user +=
        `\n\nYour previous rewrite had these problems — produce a corrected rewrite:\n` +
        fixNote.map((p) => `- ${p}`).join("\n")
    }
    let result
    try {
      result = await call(system, user)
    } catch (err) {
      // A refused or truncated rewrite is billed like any other.
      if (onUsage && err.usage) onUsage({ rel, retry: Boolean(fixNote), ...err.usage })
      throw err
    }
    // Test stubs may return a bare string; real providers return {text, usage}.
    const text = typeof result === "string" ? result : result.text
    if (onUsage && typeof result === "object" && result.usage)
      onUsage({ rel, retry: Boolean(fixNote), ...result.usage })
    return text.replace(/^```(?:markdown)?\n([\s\S]*?)\n```\s*$/m, "$1").trim() + "\n"
  }
}

// Per-call token records, appended to pilot-usage.jsonl. This is the only
// place the engine's own model spend is written down; without it the pilot's
// "under $100 per teacher" gate cannot be answered in December, because
// nothing else records what a sync cost.
export async function recordUsage(path, provider, rows, stage = "reframe") {
  if (!rows.length) return
  const stamp = new Date().toISOString()
  const lines = rows.map((r) => JSON.stringify({ ts: stamp, stage, model: provider.model, ...r }))
  await appendFile(path, lines.join("\n") + "\n")
}

// Rewrite every page body in `pages` (array of {rel, body}) in place.
// Options: cachePath + provider (required), spelling, extraMarkers (strings
// from config, matched case-insensitively as literals), allowPhrases (strings
// the markers must ignore), disabled (REFRAME=off),
// calendar (from loadCalendar, for the date comparison), call (test
// injection), log. Returns {cached, rewritten, kept} counts; `kept`
// pages shipped with the filtered-but-unreframed body and were warned about.
export async function reframeAll(pages, opts) {
  const { cachePath, provider, spelling = "US", disabled = false, log = console.log } = opts
  const cache = await loadCache(cachePath)
  // A second cache to read from, never written: the build reads the app's
  // previews, and a preview reads the build's rewrites. They are separate files
  // because the build's is committed and sent to the host, and a page someone
  // only previewed is still private.
  const other = opts.alsoReadFrom ? await loadCache(opts.alsoReadFrom) : { pages: {} }
  const system = buildSystem(spelling)
  const hashOf = (body) =>
    createHash("sha256")
      .update(`${providerId(provider)}\n${PROMPT_VERSION}\n${spelling}\n${body}`)
      .digest("hex")

  // REFRAME_PILOT=<regex over page rels>: stage a prompt change on a few pages
  // without re-rewriting the whole site. Pages matching the regex rewrite (and
  // cache) under the current prompt; any other page whose hash misses falls
  // back to its existing cache entry verbatim — no model call, no content/
  // diff — and keeps its old entry, so the eventual full run still re-rewrites
  // it. Manual runs only; auto-sync never sets it.
  //
  // A stored rewrite is only reused if its dates still match the page. That
  // catches rewrites cached before this check existed, and it stops a pilot run
  // from publishing the old dates of a page that has since been rescheduled.
  const datesOf = (page, output) => rewriteDateProblems(page.body, output, opts.calendar)
  const pilot = process.env.REFRAME_PILOT ? new RegExp(process.env.REFRAME_PILOT) : null

  const hits = []
  const misses = []
  const held = []
  for (const page of pages) {
    const hash = hashOf(page.body)
    const second = other.pages[page.rel]
    if (cache.pages[page.rel]?.hash !== hash && second?.hash === hash)
      cache.pages[page.rel] = { hash, body: second.body }
    const entry = cache.pages[page.rel]
    if (entry && datesOf(page, entry.body).length) misses.push({ page, hash })
    else if (entry && entry.hash === hash) hits.push({ page, hash, body: entry.body })
    else if (pilot && !pilot.test(page.rel) && entry) held.push({ page, body: entry.body })
    else misses.push({ page, hash })
  }

  for (const { page, body } of hits) page.body = body
  for (const { page, body } of held) page.body = body
  if (held.length)
    log(
      `reframe: pilot (${process.env.REFRAME_PILOT}) — ${held.length} non-pilot page(s) ` +
        `reusing their prior rewrites; the full re-run happens on the next normal sync`,
    )

  const kept = []
  const usageRows = []
  if (misses.length && disabled) {
    for (const { page } of misses) kept.push(page.rel)
    log(`reframe: REFRAME=off — ${misses.length} changed page(s) published WITHOUT the`)
    log(`  student-voice rewrite (deterministic filter only). Re-run with credentials:`)
    for (const rel of kept) log(`    ${rel}`)
  } else if (misses.length) {
    const call = opts.call ?? defaultCall(provider, system, (u) => usageRows.push(u))
    let done = 0
    const rewrites = pool(misses, CONCURRENCY, async ({ page, hash }) => {
      let output, problems, dateProblems, leaks
      const check = () => {
        dateProblems = datesOf(page, output)
        leaks = leakProblems(output, opts.extraMarkers, opts.allowPhrases)
        problems = [...dateProblems, ...leaks, ...problemsIn(page.body, output)]
      }
      try {
        output = await call(page.rel, page.body)
        check()
        if (problems.length) {
          output = await call(page.rel, page.body, problems)
          check()
        }
      } catch (err) {
        // Fatal (auth/config/unreachable-endpoint) errors abort the sync —
        // every remaining page would fail the same way, and content/ has not
        // been touched yet.
        if (!(err instanceof ProviderError) || err.fatal) throw err
        log(`reframe: ⚠ ${page.rel} failed (${err.message}) — publishing unreframed`)
        kept.push(page.rel)
        done++
        return
      }
      // Tone problems ship with a warning; a wrong date does not ship at all.
      // The unrewritten page has already passed the date lint, so it is the
      // version students can act on.
      if (dateProblems.length) {
        log(`reframe: ⚠ ${page.rel} changed dates in the rewrite — publishing unreframed:`)
        for (const p of dateProblems) log(`    ${p}`)
        kept.push(page.rel)
        done++
        return
      }
      page.body = output
      if (problems.length) {
        // Ship it (the diff review is the last line of defense) but do NOT
        // cache it — every future sync re-attempts and re-warns until fixed.
        log(`reframe: ⚠ ${page.rel} still has problems after retry — review its diff:`)
        for (const p of problems) log(`    ${p}`)
        if (leaks.length) log(`    ${ALLOW_HINT}`)
      } else {
        cache.pages[page.rel] = { hash, body: output }
      }
      done++
      log(`reframe: ${done}/${misses.length} ${page.rel}`)
    })
    try {
      await rewrites
    } finally {
      // Even when the run aborts: the pages before the failure were paid for.
      if (opts.usagePath) await recordUsage(opts.usagePath, provider, usageRows)
    }
  }

  // Prune entries for pages that no longer publish, and persist. A preview
  // looks at one page, so there the rest are simply not in question.
  const current = new Set(pages.map((p) => p.rel))
  if (opts.prune !== false)
    for (const rel of Object.keys(cache.pages)) if (!current.has(rel)) delete cache.pages[rel]
  cache.version = 1
  cache.provider = providerId(provider)
  cache.prompt_version = PROMPT_VERSION
  await writeFile(cachePath, JSON.stringify(cache, null, 1) + "\n")

  return {
    cached: hits.length + held.length,
    rewritten: misses.length - kept.length,
    kept: kept.length,
  }
}
