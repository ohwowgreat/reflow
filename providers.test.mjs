// Tests for how a failed model call is explained.
//
// A teacher reads these messages in the app. The distinction that matters is
// fatal or not: fatal stops the build with the site untouched, anything else
// publishes that one page unrewritten, with a warning.

import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeCaller } from "./providers.mjs"

const saved = { ...process.env }
let server, reply
before(async () => {
  // Nothing on this machine may supply a credential behind the test's back.
  for (const k of Object.keys(process.env)) if (k.startsWith("ANTHROPIC_")) delete process.env[k]
  process.env.HOME = await mkdtemp(join(tmpdir(), "providers-"))
  process.env.XDG_CONFIG_HOME = process.env.HOME
  server = createServer((req, res) => reply(res)).listen(0, "127.0.0.1")
  await new Promise((r) => server.once("listening", r))
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`
})
after(() => {
  server.close()
  process.env = saved
})

const failure = async (apiKeyEnv) => {
  try {
    await makeCaller({ kind: "anthropic", model: "test", apiKeyEnv })("system", "user")
  } catch (err) {
    return err
  }
  assert.fail("should have thrown")
}
const json = (status, body) => (res) => {
  res.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" })
  res.end(JSON.stringify(body))
}

test("no key at all is fatal, and says what to run", async () => {
  reply = () => assert.fail("nothing should be sent without a key")
  const err = await failure("REFLOW_TEST_NO_KEY")
  assert.equal(err.name, "ProviderError")
  assert.equal(err.fatal, true)
  assert.match(err.message, /REFLOW_TEST_NO_KEY.*npm run setup/s)
})

test("a rejected key is fatal, and names the key", async () => {
  process.env.REFLOW_TEST_BAD_KEY = "bad"
  reply = json(401, { type: "error", error: { type: "authentication_error", message: "no" } })
  const err = await failure("REFLOW_TEST_BAD_KEY")
  assert.equal(err.fatal, true)
  assert.match(err.message, /rejected.*REFLOW_TEST_BAD_KEY/s)
})

test("being offline is fatal: every page would fail the same way", async () => {
  process.env.REFLOW_TEST_KEY = "key"
  reply = (res) => res.destroy()
  const err = await failure("REFLOW_TEST_KEY")
  assert.equal(err.fatal, true)
  assert.match(err.message, /internet connection/)
})

test("trouble with one page is not fatal", async () => {
  process.env.REFLOW_TEST_KEY = "key"
  reply = json(400, { type: "error", error: { type: "invalid_request_error", message: "bad" } })
  assert.equal((await failure("REFLOW_TEST_KEY")).fatal, false)
})
