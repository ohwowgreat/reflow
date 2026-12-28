import { test } from "node:test"
import assert from "node:assert/strict"
import { refusal } from "./request-guard.mjs"

const host = "localhost:4600"
const ask = (method, path, headers) => refusal({ method, path, headers: { host, ...headers } })

test("the app's own requests are allowed", () => {
  const own = { origin: `http://${host}`, "sec-fetch-site": "same-origin" }
  assert.equal(ask("POST", "/api/approve", own), null)
  assert.equal(ask("GET", "/api/state", { "sec-fetch-site": "same-origin" }), null)
  assert.equal(ask("GET", "/", { "sec-fetch-site": "none" }), null)
  assert.equal(
    ask("POST", "/api/build", { host: "127.0.0.1:4600", origin: "http://127.0.0.1:4600" }),
    null,
  )
})

test("a command line request, with no browser headers, is allowed", () => {
  assert.equal(ask("GET", "/api/state", {}), null)
  assert.equal(ask("POST", "/api/build", {}), null)
})

test("another site cannot write, whatever it claims", () => {
  for (const origin of [
    "https://evil.example",
    "null", // a sandboxed frame or a local file
    "http://localhost:3000", // another app on this machine
    "https://localhost:4600",
    "http://localhost:4600.evil.example",
  ])
    assert.ok(ask("POST", "/api/approve", { origin }), origin)
  assert.ok(ask("POST", "/api/approve", { "sec-fetch-site": "cross-site" }))
})

test("another site cannot trigger the GET routes that do work", () => {
  assert.ok(ask("GET", "/api/doctor", { "sec-fetch-site": "cross-site" }))
  assert.ok(ask("GET", "/api/doctor", { "sec-fetch-site": "same-site" }))
  // A plain link to the app is only navigation.
  assert.equal(ask("GET", "/", { "sec-fetch-site": "cross-site" }), null)
})

test("a hostile domain pointed at this machine is refused by its Host", () => {
  for (const h of ["evil.example:4600", "evil.example", "localhost.evil.example:4600", ""])
    assert.ok(ask("GET", "/api/state", { host: h, "sec-fetch-site": "same-origin" }), h)
})
