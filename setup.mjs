#!/usr/bin/env node
// setup.mjs — the one command that stands up a site: `npm run setup`.
//
// It replaces the README's seventeen steps. Everything it can discover, it
// discovers: it finds candidate vaults on disk, reads the courses out of the
// one you pick, locates the calendar page, and checks the term dates the date
// lint depends on. What it cannot know it asks, in plain language, with the
// answer it would have guessed already filled in.
//
// Re-running it is safe: an existing config becomes the set of default
// answers, so this doubles as "change a setting without hand-editing JSON".
//
// Nothing here is required. wiki-site.config.json is a plain file and can
// still be written by hand; this is the friendly path to the same result.

import { readFile, writeFile, readdir, access } from "node:fs/promises"
import { join, basename, dirname } from "node:path"
import { homedir } from "node:os"
import { spawn, execFileSync } from "node:child_process"
import {
  intro,
  outro,
  text,
  password as secret,
  select,
  confirm,
  multiselect,
  spinner,
  note,
  cancel,
  isCancel,
  log,
} from "@clack/prompts"
import { parseCalendar } from "./date-check.mjs"
import { resolveKey, saveToDotEnv } from "./credentials.mjs"
import { fullPathProblem } from "./paths.mjs"
import { scaffoldVault, runVaultInterview, askVaultLocation } from "./vault-init.mjs"

const HERE = import.meta.dirname
const CONFIG = join(HERE, "wiki-site.config.json")
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

// A cancelled prompt should leave the config untouched, not half-written.
const need = (value) => {
  if (isCancel(value)) {
    cancel("Setup cancelled. Nothing was changed.")
    process.exit(0)
  }
  return value
}

// ── Discovery ───────────────────────────────────────────────────────────────

// A course vault is a directory holding CLAUDE.md beside a wiki/ folder. Look
// where people actually keep them rather than making anyone type a path.
//
// Two levels deep under each root, because vaults are routinely one folder
// further in than you would guess (Documents/Vaults/Courses, Documents/Code
// Projects/thing/vault). Depth is capped at two and hidden folders are skipped,
// so this stays a fast scan of a handful of directories rather than a search of
// the whole disk.
async function findVaults() {
  const roots = [
    homedir(),
    join(homedir(), "Documents"),
    join(homedir(), "Documents", "Vaults"),
    join(homedir(), "Documents", "Obsidian"),
    dirname(HERE),
    process.cwd(),
  ]
  const found = new Set()
  const isVault = async (dir) =>
    (await exists(join(dir, "wiki"))) && (await exists(join(dir, "CLAUDE.md")))

  const scan = async (root, depth) => {
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules")
        continue
      const dir = join(root, entry.name)
      if (await isVault(dir)) found.add(join(dir, "wiki"))
      else if (depth > 0) await scan(dir, depth - 1)
    }
  }
  for (const root of new Set(roots)) await scan(root, 1)
  return [...found].sort()
}

// Courses are wiki/classes/<code>/, and each carries an overview page whose
// frontmatter title is the course's real name.
async function findCourses(vault) {
  const courses = []
  const classesDir = join(vault, "classes")
  for (const entry of await readdir(classesDir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue
    const dir = `classes/${entry.name}`
    const overview = join(classesDir, entry.name, `${entry.name}.md`)
    let name = entry.name.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    let cohort
    const fm = await readFile(overview, "utf8").catch(() => "")
    const t = fm.match(/^title:\s*"?(.+?)"?\s*$/m)
    if (t) name = t[1]
    // "A studio course for Grade 10." → "Grade 10"
    const c = fm.match(/\bfor ([A-Z][^.,\n]{2,30}?)[.,]/)
    if (c) cohort = c[1]
    courses.push({ dir, name, ...(cohort ? { cohort } : {}) })
  }
  return courses
}

async function findCalendarPage(vault) {
  const candidates = [
    "shared/academic-calendar.md",
    "shared/school-academic-calendar.md",
    "calendar.md",
  ]
  for (const rel of candidates) if (await exists(join(vault, rel))) return rel
  return candidates[0]
}

// ── The wizard ──────────────────────────────────────────────────────────────

intro("Set up your course site")

const [major] = process.versions.node.split(".").map(Number)
if (major < 22) {
  cancel(`Node ${process.versions.node} is too old. This needs Node 22 or newer.`)
  process.exit(1)
}

const prev = JSON.parse(await readFile(CONFIG, "utf8").catch(() => "{}"))
const isPlaceholder = !prev.vault || prev.vault.includes("/ABSOLUTE/PATH/")
if (!isPlaceholder) log.info(`Updating the existing setup for "${prev.site?.title}".`)

// ── Vault ──
const s = spinner()
s.start("Looking for your course vault")
const vaults = await findVaults()
s.stop(
  vaults.length
    ? `Found ${vaults.length} vault${vaults.length === 1 ? "" : "s"}`
    : "No vault found automatically",
)

// A missing vault is a starting point, not a dead end: the wizard can build
// one from nothing, through the same interview the course-wiki-setup skill
// used to run, from the templates in vault-templates/.
let scaffolded
const createVaultAt = async (root) => {
  const answers = await runVaultInterview()
  const build = spinner()
  build.start("Building the vault")
  const result = await scaffoldVault(root, answers)
  build.stop(`Vault created at ${root}`)
  note(
    [
      `Courses: ${answers.courses.map((c) => `${c.name} (${c.type})`).join(", ")}`,
      result.calendar.termStart && result.calendar.termEnd
        ? `Term: ${answers.termName}, ${result.calendar.termStart} to ${result.calendar.termEnd}, ${result.calendar.holidays.length} holiday period(s) recorded`
        : `Term: ${answers.termName}, dates TBC. The date lint holds dated pages back until real dates exist.`,
      "Publishing: safe-by-default. No page reaches students without publish: public.",
      result.versioned
        ? "Versioned: a git repository, with the scaffold as its first commit."
        : "Versioned: no. Install git to get reversible history.",
      "",
      "Lesson and unit plans are not scaffolded on purpose: they come from",
      "ingesting your real materials, so they are grounded rather than invented.",
      "Drop syllabi, schedules, and old plans into raw/<course>/ and ask your",
      "AI to ingest them. It will read CLAUDE.md and follow the house rules.",
    ].join("\n"),
    "Your course vault",
  )
  scaffolded = answers
  return join(root, "wiki")
}

let vault
if (vaults.length) {
  vault = need(
    await select({
      message: "Which vault is this site for?",
      initialValue: vaults.includes(prev.vault) ? prev.vault : vaults[0],
      options: [
        ...vaults.map((v) => ({ value: v, label: basename(dirname(v)), hint: v })),
        { value: "__new__", label: "Create a new vault…", hint: "start from nothing" },
        { value: "__other__", label: "Somewhere else…" },
      ],
    }),
  )
} else {
  vault = need(
    await select({
      message: "No vault yet. What would you like to do?",
      options: [
        {
          value: "__new__",
          label: "Create one now",
          hint: "a few questions, then the folder is built",
        },
        { value: "__other__", label: "I already have one, let me type the path" },
      ],
    }),
  )
}
if (vault === "__new__") {
  const root = await askVaultLocation()
  if ((await exists(join(root, "CLAUDE.md"))) || (await exists(join(root, "wiki")))) {
    cancel(`${root} already holds a vault. Re-run setup and pick it from the list instead.`)
    process.exit(1)
  }
  vault = await createVaultAt(root)
}
if (vault === "__other__") {
  vault = need(
    await text({
      message: "Path to the vault's wiki folder",
      placeholder: join(homedir(), "Documents", "MyCourses", "wiki"),
      initialValue: isPlaceholder ? "" : prev.vault,
      validate: (v) => fullPathProblem(v),
    }),
  )
}
if (!(await exists(vault))) {
  const make = need(
    await confirm({
      message: `No folder at ${vault}. Create a new vault there?`,
      initialValue: true,
    }),
  )
  if (!make) {
    cancel("Setup cancelled. Nothing was changed.")
    process.exit(0)
  }
  const root = basename(vault) === "wiki" ? dirname(vault) : vault
  vault = await createVaultAt(root)
}

// ── Courses ──
s.start("Reading your courses")
const courses = await findCourses(vault)
s.stop(`Found ${courses.length} course${courses.length === 1 ? "" : "s"}`)

let chosen = courses
if (courses.length) {
  // Pre-select what the teacher chose last time, but only if that answer can
  // still apply. On a first run `prev` is the shipped placeholder, whose fake
  // "classes/example-course" matches nothing real: without this guard the
  // picker opened with every box empty, and pressing Enter — the natural way
  // to say "yes, all of them" — saved a site with zero courses. Same trap if
  // the teacher renames a course folder and re-runs setup.
  const prevDirs = isPlaceholder ? new Set() : new Set((prev.courses ?? []).map((c) => c.dir))
  const carried = courses.filter((c) => prevDirs.has(c.dir)).map((c) => c.dir)
  const picked = need(
    await multiselect({
      message: "Which courses does this site publish?",
      options: courses.map((c) => ({
        value: c.dir,
        label: c.name,
        hint: c.cohort ?? c.dir,
      })),
      initialValues: carried.length ? carried : courses.map((c) => c.dir),
      required: false,
    }),
  )
  chosen = courses.filter((c) => picked.includes(c.dir))
} else {
  log.warn("No wiki/classes/<course>/ folders yet. You can add courses to the config later.")
}

// ── Site ──
const title = need(
  await text({
    message: "What should the site be called?",
    placeholder: "Ms Okafor's Courses",
    initialValue: prev.site?.title && !isPlaceholder ? prev.site.title : "",
    validate: (v) => (v?.trim() ? undefined : "Required."),
  }),
)

const baseUrl = need(
  await text({
    message: "Site address (leave as-is if you do not have one yet)",
    initialValue: prev.site?.baseUrl && !isPlaceholder ? prev.site.baseUrl : "example.vercel.app",
    validate: (v) => {
      if (!v?.trim()) return "Required. Your host will give you one."
      if (/^https?:\/\//.test(v)) return "Just the domain, without https://"
    },
  }),
)

const spelling = need(
  await select({
    message: "Spelling in student-facing pages",
    initialValue: prev.site?.spelling ?? scaffolded?.spelling ?? "US",
    options: [
      { value: "US", label: "US English", hint: "color, analyze, catalog" },
      { value: "UK", label: "UK English", hint: "colour, analyse, catalogue" },
    ],
  }),
)

const password = need(
  await confirm({
    message: "Require a password to view the site?",
    initialValue: prev.site?.password ?? true,
  }),
)
if (!password)
  log.warn(
    "The site will be public to anyone with the link. Publish nothing you would not put on a noticeboard.",
  )

// ── Provider ──
const kind = need(
  await select({
    message: "Which AI writes the student versions of your pages?",
    initialValue: prev.provider?.kind ?? "anthropic",
    options: [
      { value: "anthropic", label: "Claude", hint: "recommended; needs an Anthropic API key" },
      {
        value: "openai-compatible",
        label: "Something else",
        hint: "OpenAI, your school's server, or a local model",
      },
    ],
  }),
)

const provider = { kind }
if (kind === "anthropic") {
  provider.model = need(
    await text({
      message: "Claude model",
      initialValue: prev.provider?.model ?? "claude-opus-4-8",
      validate: (v) => (v?.trim() ? undefined : "Required."),
    }),
  )
  provider.apiKeyEnv = "ANTHROPIC_API_KEY"
} else {
  provider.baseUrl = need(
    await text({
      message: "Server address, up to and including /v1",
      placeholder: "http://localhost:11434/v1",
      initialValue: prev.provider?.baseUrl ?? "",
      validate: (v) =>
        /^https?:\/\//.test(v ?? "") ? undefined : "Needs to start with http:// or https://",
    }),
  )
  provider.model = need(
    await text({
      message: "Model name",
      initialValue: prev.provider?.model ?? "",
      validate: (v) => (v?.trim() ? undefined : "Required."),
    }),
  )
  provider.apiKeyEnv = prev.provider?.apiKeyEnv ?? "REFRAME_API_KEY"
}

// ── Write the config ──
const calendarPage = await findCalendarPage(vault)
const config = {
  site: { title, baseUrl, password, spelling },
  vault,
  calendarPage,
  courses: chosen,
  schedule: { hour: prev.schedule?.hour ?? 18 },
  provider,
  leakMarkers: prev.leakMarkers ?? [],
  allowPhrases: prev.allowPhrases ?? [],
  linkRedirects: prev.linkRedirects ?? {},
  skipReframe: prev.skipReframe ?? [],
}
await writeFile(CONFIG, JSON.stringify(config, null, 2) + "\n")
log.success(`Saved wiki-site.config.json`)

// ── The calendar the date lint depends on ──
const cal = parseCalendar(await readFile(join(vault, calendarPage), "utf8").catch(() => ""))
if (cal.termStart && cal.termEnd) {
  log.info(
    `Term runs ${cal.termStart} to ${cal.termEnd}, ${cal.holidays.length} holiday period(s) recorded.`,
  )
} else {
  log.warn(
    `${calendarPage} has no term_start/term_end yet. Dated pages will not publish until it does:\n` +
      `  that is the check that stops a wrong date reaching students.`,
  )
}

// ── The API key ──
const keyEnv = provider.apiKeyEnv
const found = resolveKey(keyEnv)
let haveKey = Boolean(found.key)
if (haveKey && found.where !== "the environment") log.success(`Found ${keyEnv} in ${found.where}.`)
if (!haveKey) {
  const store = need(
    await confirm({
      message: `Save your ${kind === "anthropic" ? "Anthropic" : "provider"} API key now?`,
      initialValue: true,
    }),
  )
  if (store) {
    const key = need(
      // Shown as dots: this is typed in classrooms, on projectors and in calls.
      await secret({
        message: `Paste the key (it is stored in ${process.platform === "darwin" ? "your Keychain" : "a local .env"}, never in this repo)`,
        validate: (v) => (v?.trim() ? undefined : "Required, or choose no."),
      }),
    )
    if (process.platform === "darwin") {
      execFileSync("security", [
        "add-generic-password",
        "-U",
        "-a",
        process.env.USER ?? "",
        "-s",
        keyEnv,
        "-w",
        key.trim(),
      ])
      log.success(`Stored ${keyEnv} in your Keychain.`)
    } else {
      await saveToDotEnv(join(HERE, ".env"), keyEnv, key.trim())
      log.success(`Saved to .env (already gitignored).`)
    }
    process.env[keyEnv] = key.trim()
    haveKey = true
  }
}

// ── First sync ──
const runNow = need(
  await confirm({
    message: haveKey
      ? "Build the site now? (this is the run that costs AI credits)"
      : "Build the site now without the AI rewrite? (pages publish in your planning voice)",
    initialValue: true,
  }),
)

if (runNow) {
  if (!haveKey) process.env.REFRAME = "off"
  // resolveKey exports what it finds, so the sync child inherits the key.
  resolveKey(keyEnv)
  const code = await new Promise((res) =>
    spawn(process.execPath, [join(HERE, "sync.mjs")], { stdio: "inherit", cwd: HERE }).on(
      "close",
      res,
    ),
  )
  if (code !== 0) {
    note(
      "Nothing was published, which is the pipeline working: it refuses to\n" +
        "publish pages whose dates it cannot verify. Fix the dates it listed\n" +
        "in your vault, then run:  npm run setup\n\n" +
        "Or diagnose everything at once with:  npm run doctor",
      "The build stopped",
    )
    outro("Setup saved; the build needs another pass.")
    process.exit(0)
  }
}

// A teacher who has just finished setup has nothing published yet, because
// nothing publishes by default. The old version of this box listed four
// commands and none of them was the one that fixes that, so the honest next
// step depends on where they actually are.
const publicCount = (
  await Promise.all(
    (await readdir(vault, { recursive: true }))
      .filter((f) => typeof f === "string" && f.endsWith(".md"))
      .map((f) => readFile(join(vault, f), "utf8").catch(() => "")),
  )
).filter((t) => /^publish:\s*public\s*$/m.test(t)).length

note(
  [
    publicCount
      ? `Open the app:    npm run app        (${publicCount} page(s) already public)`
      : "Open the app:    npm run app",
    "Preview it:      npm start",
    "Check the setup: npm run doctor",
    "Publish daily:   ./install-autosync.sh",
    "",
    publicCount
      ? "Nothing reaches students until you say so, page by page, in the app."
      : "Nothing is published yet, which is the default. Open the app to read\neach page as a student would and choose what they see.",
  ].join("\n"),
  "What next",
)

outro(`"${title}" is set up.`)
