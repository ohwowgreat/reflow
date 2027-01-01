// The trial spends somebody's money on their own key. So: nothing is sent
// before a yes, the key is never written down, nothing is left behind, and what
// it got for the money is always kept.

import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { cleanEnv, tempDir } from "./test-support.mjs"

const TRIAL = join(import.meta.dirname, "trial")
const KEY = "sk-trial-good"

const replyTo = (body) => {
  if (body.includes('"type":"image"'))
    return "[page 1]\nG10 Bio - UNIT 2 TEST\nChapters 5, 6 and 7 ONLY"
  if (body.includes("You draft course plans")) return "# Ecology\n\n## Teacher notes\n\nA plan."
  if (body.includes("You check one teacher's course")) return "NOTHING FOUND"
  if (body.includes("You answer a teacher's question"))
    return "<answer>\nFri 11 June 2027.\n</answer>"
  return "<note>\n# A file\n\n## What it is\nA file.\n</note><changes></changes>"
}

// Stands in for Claude. `broke` has a good key and no credit.
async function claude(t, { broke = false } = {}) {
  const sent = []
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    const fail = (status, type, message) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify({ type: "error", error: { type, message } }))
    }
    if (req.headers["x-api-key"] !== KEY)
      return fail(401, "authentication_error", "invalid x-api-key")
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" })
      return res.end(JSON.stringify({ type: "model", id: "claude-opus-4-8" }))
    }
    sent.push(body)
    if (broke) return fail(400, "invalid_request_error", "Your credit balance is too low")
    res.writeHead(200, { "content-type": "text/event-stream" })
    const event = (type, rest = {}) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`)
    event("message_start", {
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "claude-opus-4-8",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 2000, output_tokens: 1 },
      },
    })
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } })
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text: replyTo(body) } })
    event("content_block_stop", { index: 0 })
    event("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 500 },
    })
    event("message_stop")
    res.end()
  })
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready))
  t.after(() => server.close())
  return { sent, url: `http://127.0.0.1:${server.address().port}` }
}

// Types each answer when it is asked for, as a person would.
async function trial(t, url, typed, { stopAt } = {}) {
  const temp = join(await tempDir(), "tmp")
  await mkdir(temp)
  t.after(() => rm(join(temp, ".."), { recursive: true, force: true, maxRetries: 10 }))
  const kept = join(temp, "..", "kept")
  await mkdir(kept)
  const child = spawn(process.execPath, [join(TRIAL, "run.mjs")], {
    env: cleanEnv({
      ANTHROPIC_BASE_URL: url,
      REFLOW_BROWSER: "off",
      TRIAL_RESULTS: kept,
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
    }),
  })
  let out = ""
  let seen = 0
  const heard = (chunk) => {
    out += chunk
    if (stopAt?.test(out)) {
      stopAt = null
      child.kill("SIGINT")
    }
    const asked = out.match(/(Key:|Type yes to start:) /g)?.length ?? 0
    for (; seen < asked; seen++) child.stdin.write(`${typed[seen] ?? ""}\n`)
  }
  child.stdout.on("data", heard)
  child.stderr.on("data", heard)
  const code = await new Promise((done) => child.on("close", done))
  const made = await readdir(kept)
  const text = made.length ? await readFile(join(kept, made[0]), "utf8") : null
  return { code, out, text, left: await readdir(temp) }
}

test("a whole trial: everything kept, the key nowhere, nothing left behind", async (t) => {
  const { sent, url } = await claude(t)
  const { code, out, text, left } = await trial(t, url, ["sk-wrong", KEY, "yes"])
  assert.equal(code, 0, out)
  assert.match(out, /does not recognise that key/)
  assert.match(out, /Done\./)
  assert.match(text, /Did not work: nothing/, text)
  assert.match(text, /Finished: yes/)
  for (const part of [
    "Reading Photo of the board.jpg",
    "Reading prior-plans/Biology 2025-26 plan.txt",
    "Asking: When is the final exam?",
    "Checking for disagreements",
    "Drafting a plan: Unit 3: Ecology",
  ])
    assert.ok(text.includes(`## ${part}`), part)
  assert.ok(!(out + text).includes(KEY))
  assert.ok(!text.includes(left.join() || "reflow-test-"))
  assert.deepEqual(left, [])
  // The AI must not be shown what it is being marked on.
  assert.ok(sent.every((body) => !body.includes("does not pick one")))

  // The price quoted before the yes has to cover what the app says later.
  const quoted = (await readFile(join(TRIAL, "run.mjs"), "utf8")).match(
    /LATER = \{ low: ([\d.]+), high: ([\d.]+) \}/,
  )
  const { later } = JSON.parse(text.split("## Estimates")[1].match(/~~~~~~\n([\s\S]*?)\n~~~~~~/)[1])
  assert.ok(later.high <= Number(quoted[2]), `${later.high}`)
  assert.ok(Math.abs(later.low - Number(quoted[1])) < 0.05, `${later.low}`)
})

test("nothing is sent without a yes, and no results are written", async (t) => {
  const { sent, url } = await claude(t)
  const { out, text, left } = await trial(t, url, [KEY, "no"])
  assert.match(out, /expects it to cost \$\d/)
  assert.match(out, /Nothing was sent/)
  assert.equal(sent.length, 0)
  assert.equal(text, null)
  assert.deepEqual(left, [])
})

test("with no credit it stops after two tries and says why", async (t) => {
  const { url } = await claude(t, { broke: true })
  const { out, text, left } = await trial(t, url, [KEY, "yes"])
  assert.match(out, /Stopped early\. Two steps in a row did not reach the AI/)
  assert.match(text, /credit balance is too low/)
  assert.equal(text.match(/^## Reading/gm).length, 2)
  assert.deepEqual(left, [])
})

// Windows has no Ctrl-C to send to another program.
test("stopped by hand, it keeps what it has", { skip: process.platform === "win32" }, async (t) => {
  const { url } = await claude(t)
  const { out, text, left } = await trial(t, url, [KEY, "y"], { stopAt: /Reading Email/ })
  assert.match(out, /Stopped early\. It was stopped by hand/)
  assert.match(text, /## Reading Biology syllabus/)
  assert.doesNotMatch(text, /## Drafting/)
  assert.deepEqual(left, [])
})
