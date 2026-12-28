import { test } from "node:test"
import assert from "node:assert/strict"
import { parseRemote, remoteVisibility, sendProblem } from "./host-visibility.mjs"

const reply = (status, type = "text/plain") => {
  const ask = async (url, opts) => {
    ask.asked = { url, opts }
    return new Response(null, { status, headers: { "content-type": type } })
  }
  return ask
}
const GIT = "application/x-git-upload-pack-advertisement"
const offline = async () => {
  throw new TypeError("fetch failed")
}

test("every way of writing a remote resolves to the same repository", () => {
  for (const remote of [
    "https://github.com/me/site.git",
    "https://github.com/me/site",
    "https://me:token@github.com/me/site.git",
    "git@github.com:me/site.git",
    "ssh://git@github.com:22/me/site.git",
    "ssh://git@ssh.github.com:443/me/site.git",
  ])
    assert.deepEqual(parseRemote(remote), { host: "github.com", path: "me/site" }, remote)
  for (const local of ["/srv/site.git", "../site.git", "file:///srv/site.git", "C:/site", ""])
    assert.equal(parseRemote(local), null, local)
})

test("the question carries no credentials", async () => {
  const ask = reply(401)
  await remoteVisibility("https://me:token@github.com/me/site.git", ask)
  assert.equal(ask.asked.url, "https://github.com/me/site.git/info/refs?service=git-upload-pack")
  assert.equal(ask.asked.opts.headers, undefined)
})

test("visibility is read from what a stranger is told", async () => {
  const remote = "git@github.com:me/site.git"
  assert.equal(await remoteVisibility(remote, reply(200, GIT)), "public")
  assert.equal(await remoteVisibility(remote, reply(401)), "private")
  assert.equal(await remoteVisibility(remote, reply(404)), "private")
  assert.equal(await remoteVisibility(remote, reply(200, "text/html")), "unknown")
  assert.equal(await remoteVisibility(remote, reply(500)), "unknown")
  assert.equal(await remoteVisibility(remote, offline), "unknown")
  assert.equal(await remoteVisibility("git@git.school.example:me/site.git", offline), "unchecked")
  assert.equal(await remoteVisibility("/srv/site.git", offline), "unchecked")
})

test("a password-protected site is never sent to a public repository", async () => {
  const remote = "https://github.com/me/site.git"
  assert.match((await sendProblem({ remote, ask: reply(200, GIT) })).join(" "), /public/)
  // Not knowing is not permission.
  assert.match((await sendProblem({ remote, ask: offline })).join(" "), /Could not check/)
  assert.equal(await sendProblem({ remote, ask: reply(401) }), null)
  // No password means public by choice.
  assert.equal(await sendProblem({ remote, password: false, ask: reply(200, GIT) }), null)
})
