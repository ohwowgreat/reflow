#!/usr/bin/env node
// Sync a course vault into Quartz's content/ directory, filtered and reframed
// for students. Configured entirely by wiki-site.config.json (see config.mjs);
// nothing school- or course-specific lives in this file.
//
// The vault is teacher-facing: it carries planning notes, unconfirmed dates,
// and internal rationale. This script is the gate between that and the
// published site. It never writes back to the vault.
//
// The publishing model is an ALLOWLIST: a page ships only when its frontmatter
// carries `publish: public`, which only the teacher grants. Everything else —
// no key, any other value, a typo — stays on the machine. There is no list of
// exceptions to maintain and no way for a new page to leak by default.
//
// Order of operations, and why it is load-bearing:
//   1. Deterministic filter (this file): drop non-public pages, strip the
//      reserved `## Teacher notes` tail, clean frontmatter, dereference links
//      to withheld pages. Runs before any model sees a page.
//   2. Blocking date lint (date-check.mjs): weekday agreement, term window,
//      holidays — against the vault's academic calendar page. Findings abort
//      the run before the model spends anything and before content/ changes.
//      DATECHECK=warn downgrades to advisory for a deliberate override.
//   3. Student-voice reframe (reframe.mjs): the configured model rewrites each
//      surviving page, cached by content hash — unchanged pages cost nothing.
//      REFRAME=off skips the model and publishes filter-only output, loudly.
//   4. Write content/ and sweep strays, so content/ is exactly this run's
//      output whatever else tries to appear in it.

import { readFile, writeFile, mkdir, rm, readdir } from "node:fs/promises"
import { join, relative, dirname } from "node:path"
import { loadConfig } from "./config.mjs"
import { reframeAll, leakProblems } from "./reframe.mjs"
import { loadCalendar, checkPublishedDates } from "./date-check.mjs"

const cfg = await loadConfig()
// Env overrides exist so the pipeline can be exercised against a fixture vault
// without touching the real content/. Normal use needs neither.
const VAULT = process.env.VAULT ?? cfg.vault
const OUT = process.env.OUT ?? join(import.meta.dirname, "content")

// ── Helpers ─────────────────────────────────────────────────────────────────

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(full)))
    else if (entry.name.endsWith(".md")) out.push(full)
  }
  return out
}

// The allowlist test. Deliberately strict: exactly `publish: public` (quotes
// tolerated), nothing else. A typo fails safe.
const isPublic = (frontmatter) => /^publish:\s*["']?public["']?\s*$/m.test(frontmatter)

// The reserved teacher-only tail. Everything from the first `## Teacher notes`
// heading to the END OF FILE is removed — structural truncation, not section
// parsing, so content below it can never survive, even under later headings
// (which are themselves a schema violation worth flagging; the failure mode is
// over-stripping, never leaking).
function stripTeacherNotes(rel, body) {
  const m = body.match(/^##[ \t]+teacher notes\b.*$/im)
  if (!m) return { body, stripped: false }
  const tail = body.slice(m.index + m[0].length)
  if (/^##[ \t]/m.test(tail))
    console.log(
      `teacher-notes: ${rel} has headings after ## Teacher notes — all removed (the section must be last)`,
    )
  return { body: body.slice(0, m.index).trimEnd() + "\n", stripped: true }
}

// A vault-authored "## Practice" H2 on lesson pages — self-check quizzes —
// travels around the model, not through it: answer keys must survive verbatim,
// and a quiz edit must not invalidate the page's cached rewrite (the cache
// hashes only the body the model sees). Split out in phase 1, re-appended
// transformed in phase 4.
function splitPractice(body) {
  const m = body.match(/^## Practice\s*$[\s\S]*?(?=^## |(?![\s\S]))/m)
  if (!m) return { body, practice: "" }
  const rest =
    (body.slice(0, m.index) + body.slice(m.index + m[0].length))
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd() + "\n"
  return { body: rest, practice: m[0].trimEnd() + "\n" }
}

// "> **Answer:** …" blockquotes become tap-to-reveal answers: details/summary
// only, which survives the static Quartz build with no script. The blank lines
// inside the block are load-bearing — the opening <details> tag's HTML block
// ends at the first blank line, so the answer text after it is parsed as
// markdown rather than shipping as literal text inside raw HTML.
function practiceDetails(md) {
  return md.replace(/(?:^> .*(?:\n|$))+/gm, (block) => {
    const inner = block.replace(/^> ?/gm, "")
    const m = inner.match(/^\*\*Answer:\*\*\s*([\s\S]*)$/)
    if (!m) return block
    return `<details class="reveal"><summary>Show answer</summary>\n\n${m[1].trimEnd()}\n\n</details>\n`
  })
}

// Links to withheld pages are retargeted (if a redirect is configured) or
// become plain text, so the site has no dead ends. Handles [[path]],
// [[path|alias]] and the [[path\|alias]] form used inside tables.
function derefDropped(text, publishedTargets) {
  return text.replace(/\[\[([^\]|]+?)(?:(\\?\|)([^\]]*?))?\]\]/g, (match, target, pipe, alias) => {
    const clean = target.split("#")[0].trim()
    if (publishedTargets.has(clean)) return match
    const label = alias ?? clean.split("/").pop().replace(/-/g, " ")
    const redirect = cfg.linkRedirects[clean]
    if (redirect && publishedTargets.has(redirect)) return `[[${redirect}${pipe ?? "|"}${label}]]`
    return label
  })
}

// Drop `sources:` (raw/ paths are internal), `tags:` (vault taxonomy), the
// `publish:` key itself, and the hero keys (rendered, not shipped); prune
// `related:` of withheld pages. `last_updated` becomes `modified`, which
// Quartz reads — content/ is regenerated every run, so mtimes are meaningless.
function cleanFrontmatter(fm, publishedTargets) {
  const lines = fm.split("\n")
  const kept = []
  let inSources = false
  for (const line of lines) {
    if (/^(tags|publish|hero|hero_alt|hero_caption):/.test(line)) continue
    if (/^sources:/.test(line)) {
      inSources = true
      continue
    }
    if (inSources) {
      if (/^\s+-\s/.test(line)) continue
      inSources = false
    }
    const relatedEntry = line.match(/^\s+-\s+"\[\[([^\]|]+?)(?:\|[^\]]*)?\]\]"\s*$/)
    if (relatedEntry && !publishedTargets.has(relatedEntry[1].split("#")[0].trim())) continue
    kept.push(line.replace(/^last_updated:/, "modified:"))
  }
  return kept.join("\n")
}

// Bare full-path wikilinks render as their slug ("academic-calendar"); alias
// them with the target's title so prose reads like prose. Table rows are
// skipped — a raw "|" inside a cell would break the row, and links there
// already use the [[path\|alias]] form.
function aliasBareLinks(body, titles) {
  return body
    .split("\n")
    .map((line) => {
      if (line.includes("|")) return line
      return line.replace(/\[\[([^\]|#\\]+)\]\]/g, (match, target) => {
        const title = titles.get(target.trim())
        return title ? `[[${target.trim()}|${title}]]` : match
      })
    })
    .join("\n")
}

// Optional per-page artwork: frontmatter `hero: img/<file>` names an image
// under quartz/static/, injected as a full-width plate above the body.
// Depth-relative path, so the site still works served from a subpath.
function heroFigure(hero, alt, caption, depth) {
  const prefix = "../".repeat(depth)
  const cap = caption ? `  <figcaption>${caption}</figcaption>\n` : ""
  return (
    `<figure class="plate plate--hero">\n` +
    `  <img src="${prefix}static/${hero}" alt="${alt}" loading="lazy" />\n` +
    cap +
    `</figure>\n\n`
  )
}

// ── Phase 1: deterministic filter ───────────────────────────────────────────
// This is the privacy gate. Everything below runs before any model sees a
// page: non-public pages and stripped teacher-notes tails never leave this
// machine.

const files = await walk(VAULT)
const all = []
for (const file of files) {
  const rel = relative(VAULT, file)
  const raw = await readFile(file, "utf8")
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n/)
  all.push({ rel, raw, fm: fmMatch?.[1] ?? "", fmLen: fmMatch?.[0].length ?? 0 })
}

const published = all.filter((f) => isPublic(f.fm))
const publishedTargets = new Set(published.map((f) => f.rel.replace(/\.md$/, "")))

const pageTitles = new Map()
let strippedCount = 0
const pages = []
for (const { rel, raw, fm, fmLen } of published) {
  let body = raw.slice(fmLen)
  const frontmatter = cleanFrontmatter(fm, publishedTargets)
  const title = fm.match(/^title:\s*"?(.+?)"?\s*$/m)?.[1]
  if (title) pageTitles.set(rel, title)
  const hero = fm.match(/^hero:\s*"?(\S+?)"?\s*$/m)?.[1]
  const heroAlt = fm.match(/^hero_alt:\s*"?(.+?)"?\s*$/m)?.[1]
  const heroCaption = fm.match(/^hero_caption:\s*"?(.+?)"?\s*$/m)?.[1]

  const tn = stripTeacherNotes(rel, body)
  body = tn.body
  if (tn.stripped) strippedCount++

  body = derefDropped(body, publishedTargets)
  body = body.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n"

  // After every deterministic clean, so the practice text got the same
  // treatment (links dereferenced) as the rest of the page.
  let practice = ""
  if (rel.includes("lesson-plans/")) ({ body, practice } = splitPractice(body))

  pages.push({ rel, frontmatter, body, practice, hero, heroAlt, heroCaption, title })
}

// ── Phase 2: blocking date lint ─────────────────────────────────────────────
// Every published date is checked against the academic calendar page:
// weekday agreement, term window, declared holidays. Findings BLOCK the run —
// before the model spends anything, before content/ changes. The calendar
// page itself is exempt (it is the authority the others are checked against).
const calendar = await loadCalendar(VAULT, cfg.calendarPage)
const calFree = pages.filter((p) => p.rel !== cfg.calendarPage)
const dateFindings = checkPublishedDates(
  calFree.map((p) => ({ rel: p.rel, body: p.body + "\n" + p.practice })),
  calendar,
)
if (dateFindings.length) {
  for (const f of dateFindings) console.log(`⚠ ${f}`)
  if (process.env.DATECHECK === "warn") {
    console.log(
      `date check: ${dateFindings.length} finding(s) — publishing anyway (DATECHECK=warn)`,
    )
  } else {
    console.error(
      `date check: ${dateFindings.length} blocking finding(s) — nothing was published. ` +
        `Fix the dates in the vault (or the calendar page), or rerun with DATECHECK=warn to override.`,
    )
    process.exit(1)
  }
}

// ── Phase 3: student-voice reframe ──────────────────────────────────────────
// The filter above can only *delete* teacher material; the surviving prose is
// still written in the vault's planning voice. This stage rewrites each body
// for students via the configured provider (see reframe.mjs), cached by
// content hash so only changed pages cost a model call. It runs before
// content/ is cleared, so a failure aborts with the previous output intact.
const skipReframe = new Set(cfg.skipReframe)
const reframeStats = await reframeAll(
  pages.filter((p) => !skipReframe.has(p.rel)),
  {
    cachePath: join(import.meta.dirname, "reframe-cache.json"),
    provider: cfg.provider,
    spelling: cfg.site.spelling,
    extraMarkers: cfg.leakMarkers,
    disabled: process.env.REFRAME === "off",
  },
)

// A skipReframe page claims "already in student voice" and never meets the
// model, so it would also never meet the model's output tripwires. Run them
// here instead: skipping the rewrite must not silently skip the check.
// Warnings carry ⚠, which is auto-sync's signal to publish nothing.
for (const page of pages) {
  if (!skipReframe.has(page.rel)) continue
  const problems = leakProblems(page.body + "\n" + page.practice, cfg.leakMarkers)
  if (!problems.length) continue
  console.log(`reframe: ⚠ ${page.rel} is in skipReframe but reads as teacher prose:`)
  for (const p of problems) console.log(`    ${p}`)
  console.log(`    Either rewrite the page for students in the vault, or drop it from skipReframe.`)
}

// ── Phase 4: write content/ ─────────────────────────────────────────────────
// Everything is rewritten from scratch each run.
for (const entry of await readdir(OUT).catch(() => [])) {
  await rm(join(OUT, entry), { recursive: true, force: true })
}
await mkdir(OUT, { recursive: true })

const studentTitles = new Map()
for (const [rel, t] of pageTitles) studentTitles.set(rel.replace(/\.md$/, ""), t)

const written = new Set()
for (const page of pages) {
  let body = aliasBareLinks(page.body, studentTitles)
  const depth = page.rel.split("/").length - 1
  // After the reframe (H1 kept verbatim), before the hero so Practice stays last.
  if (page.practice)
    body = body.trimEnd() + "\n\n" + practiceDetails(aliasBareLinks(page.practice, studentTitles))
  if (page.hero)
    body = heroFigure(page.hero, page.heroAlt ?? page.title ?? "", page.heroCaption, depth) + body

  const dest = join(OUT, page.rel)
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, page.frontmatter ? `---\n${page.frontmatter}\n---\n${body}` : body)
  written.add(page.rel)
}

// The site's own landing page, kept in this repo rather than the vault. Its
// optional `hero:` key works like any page's; `<!--stats-->` becomes a live
// count of what this run actually published (deterministic, so an all-cache
// rerun writes byte-identical output).
let home = await readFile(join(import.meta.dirname, "site-home.md"), "utf8")
home = home.replace(/\{\{SITE_TITLE\}\}/g, cfg.site.title)
const homeHero = home.match(/^hero:\s*"?(\S+?)"?\s*$/m)
if (homeHero) {
  home = home.replace(/^hero:.*\n/m, "")
  home = home.replace(
    /^(---\n[\s\S]*?\n---\n)/,
    `$1\n${heroFigure(homeHero[1], cfg.site.title, "", 0)}`,
  )
}
home = home.replace(
  /^<!--stats-->$/m,
  `**${cfg.courses.length} course${cfg.courses.length === 1 ? "" : "s"} · ${written.size} page${written.size === 1 ? "" : "s"} published**`,
)
await writeFile(join(OUT, "index.md"), home)
written.add("index.md")

// Curated folder pages. Quartz auto-generates a listing page for every
// directory with raw slugs; these give each populated folder a real title and
// a line of context instead. The child listing still renders below the body.
const folderIndexes = {
  classes: {
    title: "All courses",
    body:
      "Every course on this site. Start from a course overview:\n\n" +
      cfg.courses
        .map((c) => `- [[${c.overview}|${c.name}]]${c.cohort ? ` — ${c.cohort}` : ""}`)
        .join("\n"),
  },
  shared: {
    title: "School reference",
    body: "School-wide reference pages that apply to every course.",
  },
  concepts: {
    title: "Concepts",
    body: "Concept pages used across the courses: the place to start when revising.",
  },
  entities: {
    title: "People and works",
    body: "The thinkers, makers, and works studied, one page each.",
  },
  analyses: { title: "Notes", body: "Cross-course pages." },
}
for (const c of cfg.courses) {
  folderIndexes[c.dir] = {
    title: `${c.name} · All pages`,
    body: `Everything published for ${c.name}. Start at the [[${c.overview}|course overview]].`,
  }
  folderIndexes[`${c.dir}/lesson-plans`] = {
    title: `${c.name} · Lessons`,
    body: `Every ${c.name} lesson, in teaching order.`,
  }
  folderIndexes[`${c.dir}/unit-plans`] = {
    title: `${c.name} · Units & plans`,
    body: `${c.name} unit pages and semester plans.`,
  }
  folderIndexes[`${c.dir}/assessments`] = {
    title: `${c.name} · Assessments`,
    body: `The ${c.name} assessment register: every graded item with its date and format.`,
  }
}
for (const [dir, page] of Object.entries(folderIndexes)) {
  if (![...written].some((rel) => rel.startsWith(dir + "/"))) continue
  const rel = `${dir}/index.md`
  if (written.has(rel)) continue // a vault-authored public index wins
  await writeFile(join(OUT, rel), `---\ntitle: "${page.title}"\n---\n${page.body}\n`)
  written.add(rel)
}

// content/ may sit under a cloud-synced folder. When this script clears the
// directory, a sync client can restore what it just deleted as conflict copies
// ("index 2.md"), and those land in content/ *after* the filter has run — so
// they would reach the site unchecked. That is a filter bypass, not just
// clutter. Deleting anything this run did not itself write makes content/
// exactly the filter's output, whatever else tries to appear in it.
const strays = (await walk(OUT)).map((f) => relative(OUT, f)).filter((rel) => !written.has(rel))
for (const rel of strays) await rm(join(OUT, rel))
if (strays.length) {
  console.log(`Removed ${strays.length} stray file(s) not produced by this sync:`)
  for (const rel of strays.slice(0, 5)) console.log(`  ${rel}`)
  if (strays.length > 5) console.log(`  … and ${strays.length - 5} more`)
}

console.log(
  `Published ${published.length} of ${all.length} pages ` +
    `(${all.length - published.length} without publish: public stayed private, ` +
    `${strippedCount} teacher-notes tail${strippedCount === 1 ? "" : "s"} stripped) ` +
    `+ the site landing page.`,
)
console.log(
  `Reframed for students: ${reframeStats.cached} from cache, ` +
    `${reframeStats.rewritten} rewritten` +
    (reframeStats.kept ? `, ⚠ ${reframeStats.kept} published unreframed` : "") +
    `.`,
)
