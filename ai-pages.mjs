// ai-pages.mjs — the rules shared by everything here that asks a model to write
// for the vault: drafting a plan (plan-draft.mjs), reading a source file
// (source-notes.mjs) and answering a question (ask.mjs).
//
// What is sent has its Teacher notes cut. What comes back is held to what was
// sent: a date, weekday or web address from nowhere is named, and a link to a
// page the model was not shown becomes plain words. What is saved goes into the
// vault's own history as a commit of just those files.

import { execFile as execFileCb } from "node:child_process"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"
import { rewriteDateProblems } from "./date-check.mjs"
import { stripTeacherNotes } from "./filter.mjs"
import { vaultIdentity } from "./git-identity.mjs"
import { ProviderError, makeCaller } from "./providers.mjs"
import { alreadyCopied } from "./page-pictures.mjs"
import { sourceText } from "./source-text.mjs"
import { titleOf } from "./student-page.mjs"
import { UserError } from "./user-error.mjs"
import { splitFrontmatter } from "./vault-pages.mjs"

const execFile = promisify(execFileCb)

// About 130,000 tokens: a year's worth of planning documents, and a bill that
// still rounds to cents rather than dollars.
export const MAX_CHARS = 400_000

// "<what goes here>", but not the few HTML tags a page may really use.
export const BLANK = /<(?!\/?(?:br|sub|sup)\b)[^<>\n]{2,}>/g

export const slug = (title) =>
  title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "")

export const yamlItem = (v) => (/^[\w/][\w./ ()-]*$/.test(v) ? v : JSON.stringify(v))

export const wikilink = (rel, label) => `[[${rel.replace(/\.md$/, "")}${label ? `|${label}` : ""}]]`

// ── What is sent ────────────────────────────────────────────────────────────

export const block = (tag, attrs, text) =>
  `<${tag}${Object.entries(attrs)
    .map(([k, v]) => ` ${k}=${JSON.stringify(v)}`)
    .join("")}>\n${text}\n</${tag}>`

// `text` is what a student could read of the page, as it is typed. `facts` is
// the same with the template's blanks taken out: an example still sitting in
// one ("<Wed 2026-09-23 or TBC>") must not pass for a date the teacher gave.
export async function vaultPage(vault, rel) {
  const raw = await readFile(join(vault, rel), "utf8").catch(() => null)
  if (raw === null) return null
  const { fm, body } = splitFrontmatter(raw)
  const text = stripTeacherNotes(body).body
  return { rel, title: titleOf(fm) ?? rel, text, facts: text.replace(BLANK, "TBC").trim() }
}

// A few at a time: each file is read in a process of its own. A scan comes back
// as text if the model has copied it out before, and otherwise with the numbers
// of the pages still to be looked at.
export async function readSources(sources, scans) {
  const files = []
  for (let i = 0; i < sources.length; i += 4)
    files.push(
      ...(await Promise.all(
        sources.slice(i, i + 4).map(async ({ rel, full }) => {
          const got = await sourceText(full)
          return { rel, full, ...(got.pictures ? await alreadyCopied(full, got, scans) : got) }
        }),
      )),
    )
  return files
}

// Asks the model, and turns its failures into something to act on. Tokens are
// collected in `rows` whether or not the answer was any use: they were billed.
export function asker({ provider, call, rows, tooLong }) {
  const ask = call ?? makeCaller(provider)
  return async (system, user) => {
    try {
      const got = await ask(system, user)
      if (got.usage) rows.push(got.usage)
      return got.text
    } catch (err) {
      if (err.usage) rows.push(err.usage)
      if (err instanceof ProviderError)
        throw new UserError(
          err.cutOff ? tooLong : err.message.replace(/, then build again\./, ", then try again."),
          502,
        )
      throw err
    }
  }
}

// ── What comes back ─────────────────────────────────────────────────────────

// Line ends, a code fence around the whole answer, and any frontmatter. The
// last is dropped whole, so nothing in a reply can ever set `publish:`.
export function plainReply(text) {
  const page = text.replace(/\r\n/g, "\n").trim()
  return page
    .replace(/^```\w*\n([\s\S]*?)\n```$/, "$1")
    .trim()
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .trim()
}

export const plainTitle = (text) =>
  (text ?? "")
    .replace(/[|[\]<>"\\{}*`#]/g, "")
    .replace(/\s+/g, " ")
    .trim()

// `known` holds the pages that may be linked, without ".md".
export const keepKnownLinks = (body, known) =>
  body.replace(
    /(!?)\[\[([^\]|#\\]+)((?:#[^\]|\\]*)?)(?:\\?\|([^\]]*))?\]\]/g,
    (whole, embed, path, _, label) =>
      !embed && known.has(path.trim().replace(/\.md$/, ""))
        ? whole
        : (label ?? path.trim().split("/").pop()).trim(),
  )

// The calendar's own dates live in its frontmatter, which is never sent.
export const calendarFacts = (cal) =>
  [cal.termStart, cal.termEnd, ...cal.holidays.flatMap((h) => [h.from, h.to])]
    .filter(Boolean)
    .join("\n")

// Facts in `page` that are in nothing it was written from, in plain words.
export function madeUp(given, page, cal) {
  const problems = rewriteDateProblems(given, page, cal).map((p) =>
    p
      .replace(/^date not in the source page: (.+)$/, "The date $1 is not in anything you gave it.")
      .replace(/^wrong weekday: (.+)$/, "Wrong weekday: $1."),
  )
  for (const [url] of page.matchAll(/https?:\/\/[^\s)\]>"|]+/g))
    if (!given.includes(url.replace(/[.,;:]+$/, "")))
      problems.push(`This web address is not in anything you gave it: ${url}`)
  return problems
}

// ── What is saved ───────────────────────────────────────────────────────────

// Adds a page at `stem`.md, or numbered if that name is taken, and returns its
// path. An earlier page is never written over: the teacher may have added to it.
export async function addPage(vault, stem, text) {
  await mkdir(dirname(join(vault, stem)), { recursive: true })
  for (let n = 1; ; n++) {
    const rel = `${stem}${n > 1 ? `-${n}` : ""}.md`
    try {
      await writeFile(join(vault, rel), text, { flag: "wx" })
      return rel
    } catch (err) {
      if (err.code !== "EEXIST") throw err
    }
  }
}

// Only these pages (paths inside the wiki), whatever else is waiting there. A
// vault without git, or a commit that fails, costs the history and nothing else.
export async function commitPages({ root, vault, rels, message, trailer }) {
  if (!(await stat(join(root, ".git")).catch(() => null))) return false
  const files = rels.map((rel) => `${basename(vault)}/${rel}`)
  const git = (...args) => execFile("git", args, { cwd: root })
  try {
    await git("add", "--", ...files)
    const words = ["-m", message, ...(trailer ? ["-m", trailer] : [])]
    await git(...vaultIdentity(root), "commit", "-q", ...words, "--", ...files)
    return true
  } catch {
    return false
  }
}
