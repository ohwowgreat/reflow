// The password gate, exercised as a function. verify-deployment.sh covers the
// deployed copy; this covers what cannot be tried there without locking the
// teacher out of their own site.

import { beforeEach, mock, test } from "node:test"
import assert from "node:assert/strict"
import middleware from "./middleware"
import cfg from "./wiki-site.config.json"

const PASSWORD = "correct horse battery"
const skip = (cfg.site as { password?: boolean }).password === false && "the gate is off in config"

// Counts are kept per network for the life of the process: a fresh one per test.
let ip = 0
let network = ""
beforeEach(() => {
  process.env.SITE_PASSWORD = PASSWORD
  network = `203.0.113.${++ip}`
})

const login = (password: string, from = network) =>
  middleware(
    new Request("https://site.example/login?next=%2Fa", {
      method: "POST",
      body: new URLSearchParams({ password }),
      headers: { "x-real-ip": from },
    }),
  ) as Promise<Response>
const visit = (cookie: string, from = network) =>
  middleware(
    new Request("https://site.example/a", {
      headers: { "x-real-ip": from, ...(cookie && { cookie: `course_site_session=${cookie}` }) },
    }),
  )
const session = (res: Response) =>
  res.headers.get("set-cookie")!.match(/course_site_session=([^;]*)/)![1]

test("the right password opens the site, a wrong or empty one does not", { skip }, async () => {
  const res = await login(PASSWORD)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get("location"), "/a")
  assert.equal(await visit(session(res)), undefined, "undefined lets the request through")
  assert.equal((await login("wrong")).status, 401)
  assert.equal((await login("")).status, 401)
  assert.equal((await visit(""))!.status, 302)
})

test("no password configured serves nothing", { skip }, async () => {
  delete process.env.SITE_PASSWORD
  assert.equal((await visit(""))!.status, 503)
})

test("guessing passwords is cut off, even for a right guess", { skip }, async () => {
  const cookie = session(await login(PASSWORD))
  for (let i = 0; i < 30; i++) assert.equal((await login(`guess ${i}`)).status, 401)
  const res = await login(PASSWORD)
  assert.equal(res.status, 429)
  assert.equal(res.headers.get("retry-after"), "900")
  assert.equal(await visit(cookie), undefined, "classmates already signed in are unaffected")
  assert.equal((await login(PASSWORD, "198.51.100.1")).status, 302, "other networks are too")
})

test("the limit lifts after the window", { skip }, async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.now() })
  try {
    for (let i = 0; i < 30; i++) await login(`guess ${i}`)
    assert.equal((await login(PASSWORD)).status, 429)
    mock.timers.tick(15 * 60 * 1000)
    assert.equal((await login(PASSWORD)).status, 302)
  } finally {
    mock.timers.reset()
  }
})

test("a class making the same mistake is one guess, not thirty", { skip }, async () => {
  for (let i = 0; i < 100; i++) assert.equal((await login("Correct horse")).status, 401)
  assert.equal((await login(PASSWORD)).status, 302)
})

test("forged cookies are guesses too, and stale ones are not", { skip }, async () => {
  const cookie = session(await login(PASSWORD))
  const stale = "a".repeat(64)
  for (let i = 0; i < 100; i++) {
    const res = (await visit(stale))!
    assert.equal(res.status, 302)
    assert.match(res.headers.get("set-cookie")!, /Max-Age=0/)
  }
  assert.equal(await visit(cookie), undefined)
  for (let i = 0; i < 30; i++) await visit(String(i).padStart(64, "0"))
  assert.equal((await visit(cookie))!.status, 429)
})

test("one IPv6 network cannot buy guesses by changing address", { skip }, async () => {
  for (let i = 0; i < 30; i++) await login(`guess ${i}`, `2001:db8:0:${"7"}::${i.toString(16)}`)
  assert.equal((await login(PASSWORD, "2001:0db8:0000:0007:1:2:3:4")).status, 429)
  assert.equal((await login(PASSWORD, "2001:db8:0:8::1")).status, 302)
})
