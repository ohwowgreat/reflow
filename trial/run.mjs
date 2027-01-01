// run.mjs — put the made-up course through the real app with a real AI, and
// write down everything it says in one file.
//
// The app runs from a temporary copy with a course folder of its own, so no
// course of the teacher's is opened. The key is typed in, held in memory for
// this one run, and never written anywhere. It does not look for a key that is
// already on this computer: spending on one should be somebody's decision.

import { spawn } from "node:child_process"
import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"
import { checkNode, installMissing } from "../make-ready.mjs"

checkNode()
installMissing()
process.env.REFLOW_KEYCHAIN = "off"
// The SDK would send this beside the key that was typed in.
delete process.env.ANTHROPIC_AUTH_TOKEN
const { makeSite, startApp } = await import("../test-support.mjs")
const { setUp } = await import("../first-run.mjs")
const { tryKey } = await import("../providers.mjs")
const { cost } = await import("../pilot.mjs")

const TRIAL = import.meta.dirname
const FILES = join(TRIAL, "files")
const RESULTS = process.env.TRIAL_RESULTS ?? TRIAL // elsewhere for tests
const DIR = "classes/biology"
const LIMIT = 5 // dollars: nothing new is started once this much is spent
// Asking and checking can only be priced once the files have been read. This is
// what the app estimated for them, for this course. trial-run.test.mjs holds it.
const LATER = { low: 0.14, high: 0.9 }

class Stop extends Error {}
const say = (text = "") => console.log(text ? `  ${text}` : "")
const money = (n) => `$${n.toFixed(2)}`

// ── Questions ───────────────────────────────────────────────────────────────

let hidden = false
const screen = new Writable({
  write(chunk, _, done) {
    if (!hidden) process.stdout.write(chunk)
    done()
  },
})
const prompt = createInterface({
  input: process.stdin,
  output: screen,
  terminal: Boolean(process.stdin.isTTY),
})
const closed = new AbortController()
prompt.on("SIGINT", () => prompt.close())
prompt.on("close", () => closed.abort())

async function ask(question, { secret = false } = {}) {
  process.stdout.write("\n")
  // A question redraws its own line, so the words have to be part of it. For a
  // key nothing is drawn at all, and they go on the screen first.
  const words = `  ${question} `
  if (secret) process.stdout.write(words)
  hidden = secret
  try {
    return (await prompt.question(secret ? "" : words, { signal: closed.signal })).trim()
  } catch {
    throw new Stop("Stopped. Nothing was sent to the AI.")
  } finally {
    hidden = false
    if (secret) process.stdout.write("\n")
  }
}

async function askForKey(provider) {
  say("Paste a Claude API key and press Return. It will not show as you paste.")
  say("You can make one at https://platform.claude.com. A new key with a low")
  say("spending limit, deleted afterwards, is the safest kind.")
  for (;;) {
    const key = await ask("Key:", { secret: true })
    if (!key) throw new Stop("No key was entered. Nothing was sent to the AI.")
    const tried = /\s/.test(key)
      ? { wrong: "That is more than a key." }
      : await tryKey(provider, key)
    if (tried.ok) return key
    if (tried.unsure)
      throw new Stop(`${tried.unsure} Check your internet connection and try again.`)
    say(tried.wrong)
  }
}

// ── The run ─────────────────────────────────────────────────────────────────

const answers = JSON.parse(await readFile(join(TRIAL, "answers.json"), "utf8"))
const startedAt = new Date()
const results = []
const failed = []
let site, app, key, provider
let begun = false
let spent = 0
let stopped = null

async function addUp() {
  const rows = await readFile(join(site.site, "pilot-usage.jsonl"), "utf8").catch(() => "")
  spent = rows
    .split("\n")
    .filter(Boolean)
    .reduce((sum, row) => sum + (cost(provider.model, JSON.parse(row)) ?? 0), 0)
}

// The app's own words when it refuses, as the teacher would see them.
async function send(call) {
  const { status, data } = await call
  if (status >= 300) throw new Error(data?.error ?? `The app answered ${status}.`)
  return data
}

let nothing = 0
async function step(name, work) {
  if (stopped) return
  if (spent >= LIMIT) {
    stopped = `It had spent ${money(spent)}, and the limit is ${money(LIMIT)}.`
    return
  }
  say(`${name} …`)
  const from = Date.now()
  const before = spent
  let text
  try {
    text = await work()
  } catch (err) {
    if (stopped) return
    text = `**This did not work:** ${err.message}`
    failed.push(`${name}: ${err.message}`)
    say(`  did not work: ${err.message}`)
  }
  await addUp()
  // Two in a row that cost nothing never reached the AI: it is the key, the
  // credit or the connection, and the next would go the same way.
  nothing = spent > before ? 0 : nothing + 1
  if (nothing === 2) stopped = "Two steps in a row did not reach the AI."
  const took = `${Math.round((Date.now() - from) / 1000)} seconds, ${money(spent - before)}`
  results.push(`## ${name}\n\n_${took}_\n\n${text}`)
}

const fenced = (text) => `~~~~~~\n${text.trim()}\n~~~~~~`
const asJson = (value) => fenced(JSON.stringify(value, null, 2))

async function prepare() {
  site = await makeSite()
  await rm(site.configPath)
  const folder = join(site.root, "course")
  await setUp({ ...answers.setup, folder }, site.configPath)
  provider = JSON.parse(await readFile(site.configPath, "utf8")).provider
  return folder
}

async function run(folder) {
  const page = (rel) => readFile(join(folder, "wiki", rel.replace(/(\.md)?$/, ".md")), "utf8")
  app = await startApp(site.site, { [provider.apiKeyEnv]: key })
  for (const entry of await readdir(FILES, { withFileTypes: true }))
    if (entry.isFile())
      await send(app.upload("biology", entry.name, await readFile(join(FILES, entry.name))))
  await cp(join(FILES, "prior-plans"), join(folder, "raw", "biology", "prior-plans"), {
    recursive: true,
  })

  const sources = (await send(app.get("/api/state"))).materials.map((m) => m.rel)
  const reading = await send(app.post("/api/notes/check", { dir: DIR, sources }))
  const { kind, about, from, days, first, count } = answers.draft
  const week = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
  const drafting = await send(
    app.post("/api/draft/check", {
      dir: DIR,
      kind,
      style: answers.setup.classes[0].type,
      request: about,
      sources: from.map((name) => `biology/${name}`),
      days: days.map((day) => week.indexOf(day)),
      first,
      count,
    }),
  )
  const total = (k) => reading.cost[k] + drafting.cost[k] + LATER[k]
  say()
  say(`This sends the made-up course to ${reading.to}: ${sources.length} files to read,`)
  say(
    `${answers.questions.length} questions, one check and one plan. None of your own files are sent.`,
  )
  say(
    `Reflow expects it to cost ${money(total("low"))} to ${money(total("high"))}. It starts nothing new`,
  )
  say(`once it has spent ${money(LIMIT)}.`)
  if (!/^y(es)?$/i.test(await ask("Type yes to start:")))
    throw new Stop("Stopped. Nothing was sent to the AI.")
  begun = true
  prompt.close() // from here Ctrl-C is for the run, not for a question
  say()

  for (const rel of sources)
    await step(`Reading ${rel.slice("biology/".length)}`, async () => {
      const note = await send(app.post("/api/notes", { checked: reading.checked, rel }))
      const remarks = note.problems.length ? `The app's remarks: ${asJson(note.problems)}\n\n` : ""
      return `Suggested changes: ${note.changes}\n\n${remarks}${fenced(await page(note.rel))}`
    })
  results.push(
    `## Every suggested change\n\n${asJson((await send(app.get("/api/state"))).changes)}`,
  )

  const estimates = { ask: null, check: null }
  for (const { ask: question } of answers.questions)
    await step(`Asking: ${question}`, async () => {
      estimates.ask ??= (await send(app.get(`/api/ask/options?dir=${DIR}`))).cost
      const answer = await send(app.post("/api/ask", { dir: DIR, question }))
      const { html, id, ...rest } = answer
      const saved = await app.post("/api/ask/save", { id })
      const text = saved.status === 201 ? await page(saved.data.rel) : html
      return `${fenced(text)}\n\nWhat the app checked:\n\n${asJson(rest)}`
    })

  await step("Checking for disagreements", async () => {
    const ready = await send(app.post("/api/check/prepare", { dir: DIR }))
    estimates.check = ready.cost
    await send(app.post("/api/check", { checked: ready.checked }))
    return asJson(await send(app.get(`/api/check?dir=${DIR}`)))
  })

  await step(`Drafting a plan: ${about}`, async () => {
    const draft = await send(app.post("/api/draft", { checked: drafting.checked }))
    const saved = await send(app.post("/api/draft/save", { id: draft.id }))
    return `The app's remarks: ${asJson(draft.problems)}\n\n${fenced(await page(saved.rel))}`
  })
  const { ask: one, check } = estimates
  if (one && check)
    results.push(
      `## Estimates\n\n${asJson({
        reading: reading.cost,
        drafting: drafting.cost,
        later: {
          low: one.low * answers.questions.length + check.low,
          high: one.high * answers.questions.length + check.high,
        },
      })}`,
    )
}

async function writeResults() {
  const two = (n) => String(n).padStart(2, "0")
  const d = startedAt
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
  const file = join(RESULTS, `Results ${stamp}.md`)
  const head = [
    "# Trial results",
    "",
    `- Model: ${provider.model}`,
    `- Spent: ${money(spent)}, by the app's own count`,
    `- Took: ${Math.round((Date.now() - startedAt) / 60000)} minutes`,
    `- Did not work: ${failed.length ? failed.join("; ") : "nothing"}`,
    `- Finished: ${stopped ? `no. ${stopped}` : "yes"}`,
    "",
    "",
  ].join("\n")
  // This file is made to be passed on, so nothing about the computer goes in it.
  const text = [
    [key, "[key]"],
    [site.root, "[trial]"],
    [homedir(), "~"],
  ].reduce((t, [find, put]) => t.replaceAll(find, put), head + results.join("\n\n") + "\n")
  await writeFile(file, text)
  return file
}

console.log("\n  Trying Reflow's AI on a made-up course\n")
let stopping
// Ctrl-C reaches the app too, so it may already have gone: do not wait for long.
const stopApp = () =>
  (stopping ??= app && Promise.race([app.stop(), new Promise((done) => setTimeout(done, 3000))]))
process.on("SIGINT", () => {
  stopped ??= "It was stopped by hand."
  stopApp()
})
try {
  const folder = await prepare()
  key = await askForKey(provider)
  await run(folder)
} catch (err) {
  if (!begun) {
    say()
    say(err instanceof Stop ? err.message : `This could not start: ${err.message}`)
    process.exitCode = 1
  } else stopped ??= err.message
} finally {
  if (begun) {
    const file = await writeResults()
    say()
    say(stopped ? `Stopped early. ${stopped}` : "Done.")
    say(`It spent ${money(spent)}. Everything the AI said is in:`)
    say(file)
    if (process.platform === "darwin" && process.env.REFLOW_BROWSER !== "off")
      spawn("open", ["-R", file], { stdio: "ignore" }).on("error", () => {})
  }
  say()
  prompt.close()
  await stopApp()
  if (site) await rm(site.root, { recursive: true, force: true, maxRetries: 10 })
}
