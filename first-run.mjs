// first-run.mjs — setup, in the browser, the first time the app is opened.
//
// The wizard asks some twenty-five questions in a terminal, and until they were
// answered the app would not start. Most of them can wait: only a school and one
// class are needed to make a folder worth opening, and the rest is in Settings
// or on the pages themselves. So the app asks that much and goes on.
//
// It is its own small server, on the app's own port, which stops when it is
// done. The app then starts as it always has, with a config to load, and never
// has to cope with not having one.
//
// The config is written last. Anything that fails before that leaves the app
// asking again, not half set up.

import { access, readFile, readdir } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { cannotListen } from "./app-port.mjs"
import { readDates } from "./calendar-page.mjs"
import { CONFIG_PATH, loadConfig, needsSetup } from "./config.mjs"
import { nameProblem } from "./course-pages.mjs"
import { slugCourse, writeConfig } from "./course-workspace.mjs"
import { resolveKey, saveKey } from "./credentials.mjs"
import { fullPathProblem } from "./paths.mjs"
import { tryKey } from "./providers.mjs"
import { refusal } from "./request-guard.mjs"
import { UserError } from "./user-error.mjs"
import { findCalendarPage, findCourses, findVaults } from "./vault-find.mjs"
import { scaffoldVault, suggestCode } from "./vault-init.mjs"

const HERE = import.meta.dirname
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )
const taken = async (dir) => (await readdir(dir).catch(() => [])).some((f) => f !== ".DS_Store")

// Somewhere with nothing in it: a folder's existing contents are not ours to
// sort through, or to put under git.
export async function freeFolder(home = homedir()) {
  for (let n = 1; ; n++) {
    const dir = join(home, "Documents", n === 1 ? "Courses" : `Courses ${n}`)
    if (!(await taken(dir))) return dir
  }
}

const line = (value, what, { required = false } = {}) => {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (required && !text) throw new UserError(`${what} is needed.`)
  if (nameProblem(text)) throw new UserError(`${what}: ${nameProblem(text)}`)
  return text
}

// Short names for folders. A teacher never has to think one up.
function withCodes(classes) {
  const used = new Set(["shared"])
  return classes.map((c, i) => {
    const wanted = slugCourse(suggestCode(c.name))
    const base = wanted.length > 1 ? wanted : slugCourse(c.name).slice(0, 12) || `class-${i + 1}`
    let code = base.replace(/-+$/, "")
    for (let n = 2; used.has(code); n++) code = `${base}-${n}`
    used.add(code)
    return { ...c, code }
  })
}

// The folder someone names may be the vault or the wiki/ inside it.
async function wikiIn(folder) {
  const typed = String(folder ?? "").trim()
  if (fullPathProblem(typed)) throw new UserError(`Folder: ${fullPathProblem(typed)}`)
  for (const dir of [join(typed, "wiki"), typed])
    if (basename(dir) === "wiki" && (await exists(dir))) return resolve(dir)
  throw new UserError(`${typed} is not a Reflow folder: there is no "wiki" folder in it.`)
}

function providerFrom(input, shipped) {
  if (input?.kind !== "openai-compatible")
    return {
      kind: "anthropic",
      model: shipped?.model ?? "claude-opus-4-8",
      apiKeyEnv: "ANTHROPIC_API_KEY",
    }
  const baseUrl = String(input.baseUrl ?? "").trim()
  if (!URL.canParse(baseUrl) || !/^https?:\/\//.test(baseUrl))
    throw new UserError("The AI server's address needs to start with http:// or https://")
  const model = String(input.model ?? "").trim()
  if (!model) throw new UserError("The AI model's name is needed.")
  return { kind: "openai-compatible", baseUrl, model, apiKeyEnv: "REFRAME_API_KEY" }
}

// Everything is checked before anything is written. Returns what to tell them.
export async function setUp(input, configPath = CONFIG_PATH) {
  const shipped = JSON.parse(await readFile(configPath, "utf8").catch(() => "{}"))
  const title = line(input.title, "The site's name") || "My Courses"
  const spelling = input.spelling === "UK" ? "UK" : "US"
  const provider = providerFrom(input.provider, shipped.provider)
  const key = String(input.key ?? "").trim()

  let wiki = null
  let answers = null
  let root = null
  if (input.existing) wiki = await wikiIn(input.existing)
  else {
    const school = line(input.school, "Your school's name", { required: true })
    const classes = (Array.isArray(input.classes) ? input.classes : [])
      .map((c) => ({
        name: line(c?.name, "Class name"),
        cohort: line(c?.cohort, "Year or group"),
        type: c?.type === "studio" ? "studio" : "seminar",
        meets: "",
      }))
      .filter((c) => c.name)
    if (!classes.length) throw new UserError("Name at least one class.")
    const dates = readDates(input)
    root = String(input.folder ?? "").trim() || (await freeFolder())
    if (fullPathProblem(root)) throw new UserError(`Folder: ${fullPathProblem(root)}`)
    if (await taken(root))
      throw new UserError(`${root} already has things in it. Choose a new or empty folder.`, 409)
    answers = {
      school,
      spelling,
      termName: dates.termName || "this term",
      termStart: dates.termStart ?? "TBC",
      termEnd: dates.termEnd ?? "TBC",
      holidays: dates.holidays,
      bellSchedule: "",
      framework: [],
      noticeRule: "",
      courses: withCodes(classes),
    }
  }

  const notes = []
  if (key) {
    const tried = await tryKey(provider, key)
    if (tried.wrong) throw new UserError(tried.wrong)
    if (tried.unsure) notes.push(`${tried.unsure} It was saved as you entered it.`)
  }

  if (answers) {
    await scaffoldVault(root, answers)
    wiki = join(root, "wiki")
  }
  if (key) await saveKey(provider.apiKeyEnv, key)
  const courses = answers
    ? answers.courses.map(({ code, name, cohort }) => ({
        dir: `classes/${code}`,
        name,
        ...(cohort ? { cohort } : {}),
      }))
    : await findCourses(wiki)
  await writeConfig(configPath, {
    ...shipped,
    site: { title, baseUrl: "example.vercel.app", password: true, spelling },
    vault: wiki,
    calendarPage: await findCalendarPage(wiki),
    courses,
    provider,
  })
  await loadConfig(configPath)
  return { folder: root ?? resolve(wiki, ".."), classes: courses.map((c) => c.name), notes }
}

async function options() {
  const found = await findVaults()
  return {
    folder: await freeFolder(),
    found: await Promise.all(
      found.map(async (wiki) => ({
        wiki,
        folder: resolve(wiki, ".."),
        classes: (await findCourses(wiki)).map((c) => c.name),
      })),
    ),
    // Someone may have one already, from the wizard or another copy.
    hasKey: Boolean(resolveKey("ANTHROPIC_API_KEY").key),
  }
}

const readJson = async (req) => {
  let text = ""
  for await (const chunk of req) {
    text += chunk
    if (text.length > 1e6) throw new UserError("That is too much to send at once.", 413)
  }
  try {
    return JSON.parse(text || "{}")
  } catch {
    throw new UserError("The request could not be read.")
  }
}

// Resolves once there is a config to load, at once if there already is.
export async function firstRun(port) {
  if (!(await needsSetup())) return
  let finished
  const done = new Promise((r) => (finished = r))
  let busy = false

  const server = createServer(async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, {
        "content-type": `${type}; charset=utf-8`,
        "cache-control": "no-store",
        "content-security-policy": "frame-ancestors 'none'",
        "x-frame-options": "DENY",
      })
      res.end(body)
    }
    const json = (status, data) => send(status, "application/json", JSON.stringify(data))
    const path = new URL(req.url, "http://localhost").pathname
    const refused = refusal({ method: req.method, path, headers: req.headers })
    if (refused) return json(403, { error: refused })
    try {
      if (path === "/") {
        // The app's own styles, so the two cannot drift apart.
        const app = await readFile(join(HERE, "ui", "index.html"), "utf8")
        const page = await readFile(join(HERE, "ui", "setup.html"), "utf8")
        const styles = app.match(/<style>[\s\S]*?<\/style>/)[0]
        return send(
          200,
          "text/html",
          page.replace("<!-- styles -->", () => styles),
        )
      }
      if (path === "/ui/dates.mjs")
        return send(200, "text/javascript", await readFile(join(HERE, "ui", "dates.mjs"), "utf8"))
      if (path === "/api/state") return json(200, { settingUp: true })
      if (path === "/api/setup" && req.method === "GET") return json(200, await options())
      if (path === "/api/setup" && req.method === "POST") {
        // A second click must not make a second folder.
        if (busy) throw new UserError("Already setting up.", 409)
        busy = true
        try {
          const result = await setUp(await readJson(req))
          res.on("close", finished)
          return json(200, result)
        } finally {
          busy = false
        }
      }
      json(404, { error: "not found" })
    } catch (err) {
      if (err instanceof UserError) return json(err.status, { error: err.message })
      console.error(err)
      json(500, { error: err.message })
    }
  })
  server.on("error", (err) => cannotListen(err, port))
  server.listen(port, "127.0.0.1", () => {
    console.log("")
    console.log("  Let's set up Reflow. Open this in your browser:")
    console.log(`  http://localhost:${port}`)
    console.log("")
    console.log("  Keep this window open while you use it. Ctrl-C to stop.")
    console.log("")
  })
  await done
  await new Promise((closed) => {
    server.close(closed)
    server.closeAllConnections()
  })
}
