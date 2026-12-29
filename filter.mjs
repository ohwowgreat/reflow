// filter.mjs — the deterministic privacy filter, as pure functions.
//
// This is the safety core of the pipeline. Everything here runs before any page
// reaches a model, and every function is pure: string in, string out, no I/O and
// no config lookups. That is deliberate. These are the rules a school's IT
// review actually cares about, so they are a named, readable, independently
// testable unit rather than closures buried in the sync script.
//
// sync.mjs sequences them; filter.test.mjs proves they hold.

// The allowlist test. Deliberately strict: exactly `publish: public` (quotes
// tolerated), nothing else. Any other value, a typo, a missing key, or the word
// appearing anywhere but at the start of a line all fail safe to private.
export const isPublic = (frontmatter) => /^publish:\s*["']?public["']?\s*$/m.test(frontmatter)

// Notes on the teacher's source files, and answers they saved. Both can describe a
// test or an answer key, so unlike every other page they have no way to be
// published: the key is ignored on them, by the app and by the build.
export const NOTES_FOLDER = "source-notes"
export const ANSWERS_FOLDER = "saved-answers"
export const isPrivateNote = (rel) =>
  rel
    .toLowerCase()
    .split(/[\\/]/)
    .some((part) => part === NOTES_FOLDER || part === ANSWERS_FOLDER)

// Whether a vault page goes on the site. This, not the key alone, is the test.
export const isPublished = (rel, frontmatter) => isPublic(frontmatter) && !isPrivateNote(rel)

// The reserved teacher-only tail. Everything from the first Teacher notes
// marker to the END OF FILE is removed: structural truncation, not section
// parsing, so content below it can never survive, even under later headings
// (which are themselves a schema violation). The failure mode is over-
// stripping, never leaking.
//
// The schema has one spelling, `## Teacher notes`. A page typed by a person has
// several, and a near miss that publishes the whole section is the one failure
// this file exists to prevent. So two shapes count as the marker:
//
//   a heading of any level containing the phrase   ### 🔒 Teacher's notes
//   a line that is only the phrase, or opens with  **Teacher notes**
//   it as a label, whatever markup it wears        > [!note] Teacher notes:
//
// A sentence that merely mentions teacher notes is neither, and leaves the page
// alone; the tripwire in reframe.mjs reports the mentions worth a look.
const NOTES_PHRASE =
  "(?:(?:teacher(?:['’]s|s['’]?)?|teaching)[ \\t-]+notes?" +
  "|notes?[ \\t]+(?:for|to)[ \\t]+(?:the[ \\t]+)?teachers?" +
  "|teachers?[ \\t-]+only)(?![\\p{L}\\p{N}])"
const NOTES_MARKER = new RegExp(
  // Setext headings need no case of their own: their text line is a bare label.
  `^[ \\t>]*#{1,6}[ \\t].*?(?<![\\p{L}\\p{N}])${NOTES_PHRASE}.*$` +
    `|^(?:[^\\p{L}\\n|]*|[ \\t>]*\\[![\\w-]+\\][^\\p{L}\\n|]*)${NOTES_PHRASE}` +
    `[*_]*[ \\t]*(?:\\([^)\\n]*\\))?[*_]*[ \\t]*(?::.*)?$`,
  "imu",
)

// Returns {body, stripped, headingsAfter, variant}. `headingsAfter` lets the
// caller warn about a misplaced section and `variant` about a marker that is
// not the schema's own, neither changing what is removed.
export function stripTeacherNotes(body) {
  const m = body.match(NOTES_MARKER)
  if (!m) return { body, stripped: false, headingsAfter: false, variant: null }
  const tail = body.slice(m.index + m[0].length)
  return {
    body: body.slice(0, m.index).trimEnd() + "\n",
    stripped: true,
    headingsAfter: /^##[ \t]/m.test(tail),
    variant: /^##[ \t]+teacher notes\b/i.test(m[0]) ? null : m[0].trim(),
  }
}

// A vault-authored "## Practice" H2 on lesson pages — self-check quizzes —
// travels around the model, not through it: answer keys must survive verbatim,
// and a quiz edit must not invalidate the page's cached rewrite (the cache
// hashes only the body the model sees). Split out in phase 1, re-appended
// transformed in phase 4.
export function splitPractice(body) {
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
export function practiceDetails(md) {
  return md.replace(/(?:^> .*(?:\n|$))+/gm, (block) => {
    const inner = block.replace(/^> ?/gm, "")
    const m = inner.match(/^\*\*Answer:\*\*\s*([\s\S]*)$/)
    if (!m) return block
    return `<details class="reveal"><summary>Show answer</summary>\n\n${m[1].trimEnd()}\n\n</details>\n`
  })
}

// Links to withheld pages are retargeted (if a redirect is configured) or
// become plain text, so the site has no dead ends and no link ever reveals the
// existence of an unpublished page. Handles [[path]], [[path|alias]] and the
// [[path\|alias]] form used inside tables.
export function derefDropped(text, publishedTargets, redirects = {}) {
  return text.replace(/\[\[([^\]|]+?)(?:(\\?\|)([^\]]*?))?\]\]/g, (match, target, pipe, alias) => {
    const clean = target.split("#")[0].trim()
    if (publishedTargets.has(clean)) return match
    const label = alias ?? clean.split("/").pop().replace(/-/g, " ")
    const redirect = redirects[clean]
    if (redirect && publishedTargets.has(redirect)) return `[[${redirect}${pipe ?? "|"}${label}]]`
    return label
  })
}

// Frontmatter keys that never reach the site, each dropped along with any
// indented block under it: vault taxonomy (`tags`), source provenance
// (`sources`), the allowlist key itself (`publish`), the hero keys (rendered
// into the body rather than shipped), and the calendar's machine-readable date
// fields, which are input to the date lint and mean nothing to a reader.
export const DROP_KEYS = [
  "tags",
  "publish",
  "sources",
  "hero",
  "hero_alt",
  "hero_caption",
  "term_start",
  "term_end",
  "holidays",
]

// Prune `related:` of withheld pages. `last_updated` becomes `modified`, which
// Quartz reads — content/ is regenerated every run, so mtimes are meaningless.
export function cleanFrontmatter(fm, publishedTargets) {
  const kept = []
  let dropping = false
  for (const line of fm.split("\n")) {
    // A top-level key resets the decision; anything indented under it inherits.
    if (/^[A-Za-z_][\w-]*:/.test(line)) dropping = DROP_KEYS.some((k) => line.startsWith(k + ":"))
    if (dropping) continue
    const relatedEntry = line.match(/^\s+-\s+"\[\[([^\]|]+?)(?:\|[^\]]*)?\]\]"\s*$/)
    if (relatedEntry && !publishedTargets.has(relatedEntry[1].split("#")[0].trim())) continue
    kept.push(line.replace(/^last_updated:/, "modified:"))
  }
  // A list key whose every entry was pruned (all its targets withheld) would
  // ship as a dangling `related:` with no value. Drop the orphaned key too.
  return kept
    .filter((line, i) => !/^related:\s*$/.test(line) || /^\s+-\s/.test(kept[i + 1] ?? ""))
    .join("\n")
}

// Bare full-path wikilinks render as their slug ("academic-calendar"); alias
// them with the target's title so prose reads like prose. Table rows are
// skipped — a raw "|" inside a cell would break the row, and links there
// already use the [[path\|alias]] form.
export function aliasBareLinks(body, titles) {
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
export function heroFigure(hero, alt, caption, depth) {
  const prefix = "../".repeat(depth)
  const cap = caption ? `  <figcaption>${caption}</figcaption>\n` : ""
  return (
    `<figure class="plate plate--hero">\n` +
    `  <img src="${prefix}static/${hero}" alt="${alt}" loading="lazy" />\n` +
    cap +
    `</figure>\n\n`
  )
}
