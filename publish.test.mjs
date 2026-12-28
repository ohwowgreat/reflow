// The two ways a build leaves the machine, run for real against a git remote in
// a temporary folder. A mistake here is one students see.

import { test } from "node:test"
import assert from "node:assert/strict"
import { rm, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { git, makeSite, NO_IDENTITY, run } from "./test-support.mjs"

const LESSON = "classes/bio/lesson-plans/bio-w01.md"
// Filter-only builds: no model, and sync marks every page with a warning.
const NO_MODEL = { REFRAME: "off" }
const AUTHOR = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
}

// The daily publish is a macOS job (launchd, Keychain) and speaks shell.
const MAC_OR_LINUX = { skip: process.platform === "win32" && "auto-sync runs on macOS" }

async function published(t, config = {}) {
  const s = await makeSite({ config })
  t.after(() => rm(s.root, { recursive: true, force: true, maxRetries: 10 }))
  await s.page(LESSON, "# Cells\n\nYou will draw a cell.\n")
  const remote = join(s.root, "remote.git")
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote])
  git(s.site, "init", "-q", "-b", "main")
  git(s.site, "add", "-A")
  git(s.site, "commit", "-q", "-m", "start")
  git(s.site, "remote", "add", "origin", remote)
  git(s.site, "push", "-q", "-u", "origin", "main")
  const online = (path) => {
    try {
      return git(remote, "show", `main:${path}`)
    } catch {
      return null
    }
  }
  return { ...s, remote, online, head: () => git(remote, "rev-parse", "main") }
}

test("Put it online sends the build, and only a build that is up to date", async (t) => {
  const s = await published(t)
  assert.equal((await run(s.site, "sync.mjs", NO_MODEL)).code, 0)
  const sent = await run(s.site, "put-online.mjs", AUTHOR)
  assert.equal(sent.code, 0, sent.out)
  assert.match(s.online(`content/${LESSON}`), /You will draw a cell/)

  const again = await run(s.site, "put-online.mjs", AUTHOR)
  assert.match(again.out, /already online/)

  // The page is taken down, and the build has not caught up.
  const head = s.head()
  await s.page(LESSON, "# Cells\n\nPrivate now.\n", { live: false })
  const later = new Date(Date.now() + 5000)
  await utimes(join(s.wiki, LESSON), later, later)
  await writeFile(join(s.site, "content", "extra.md"), "something to send\n")
  const refused = await run(s.site, "put-online.mjs", AUTHOR)
  assert.equal(refused.code, 1)
  assert.match(refused.out, /Build the site first/)
  assert.equal(s.head(), head)
  assert.equal(git(s.site, "rev-parse", "HEAD"), head, "a refusal should not leave a commit behind")
})

test("Put it online says so when the send fails, and leaves the site as it was", async (t) => {
  const s = await published(t)
  await run(s.site, "sync.mjs", NO_MODEL)
  git(s.site, "remote", "set-url", "origin", join(s.root, "nowhere.git"))
  const got = await run(s.site, "put-online.mjs", AUTHOR)
  assert.equal(got.code, 1)
  assert.match(got.out, /nothing changed online/)
})

test("Put it online explains a git that has never been told a name", async (t) => {
  const s = await published(t)
  await run(s.site, "sync.mjs", NO_MODEL)
  const head = s.head()
  const got = await run(s.site, "put-online.mjs", NO_IDENTITY)
  assert.equal(got.code, 1)
  assert.match(got.out, /git config --global user\.name/)
  assert.doesNotMatch(got.out, /node:internal|Error:/)
  assert.equal(s.head(), head)
})

test("auto-sync publishes a clean run", MAC_OR_LINUX, async (t) => {
  const s = await published(t, { skipReframe: [LESSON] })
  const got = await run(s.site, "auto-sync.mjs", { ...AUTHOR, ANTHROPIC_API_KEY: "unused" })
  assert.equal(got.code, 0, got.out)
  assert.match(s.online(`content/${LESSON}`), /You will draw a cell/)
  assert.match((await run(s.site, "auto-sync.mjs", AUTHOR)).out, /nothing to publish/)
})

test("auto-sync explains a git that has never been told a name", MAC_OR_LINUX, async (t) => {
  const s = await published(t, { skipReframe: [LESSON] })
  const head = s.head()
  const got = await run(s.site, "auto-sync.mjs", { ...NO_IDENTITY, ANTHROPIC_API_KEY: "unused" })
  assert.equal(got.code, 1)
  assert.match(got.out, /git config --global user\.name/)
  assert.doesNotMatch(got.out, /node:internal/)
  assert.equal(s.head(), head)
})

test("auto-sync publishes nothing when there is anything to look at", MAC_OR_LINUX, async (t) => {
  const s = await published(t)
  const head = s.head()
  const quiet = async (what, env = {}) => {
    const got = await run(s.site, "auto-sync.mjs", { ...AUTHOR, ...env })
    assert.equal(s.head(), head, `${what} was published:\n${got.out}`)
    return got
  }
  await quiet("a run with warnings", NO_MODEL)

  await s.page(LESSON, "# Cells\n\nMeet on Mon 2026-09-16.\n")
  assert.equal((await quiet("a page with a wrong date", NO_MODEL)).code, 1)

  await s.page(LESSON, "# Cells\n")
  await writeFile(join(s.site, "site-home.md"), "half-finished\n")
  assert.match((await quiet("a repository someone is working in")).out, /resolve manually/)

  git(s.site, "checkout", "-q", "site-home.md")
  git(s.site, "checkout", "-q", "-b", "trying-something")
  assert.match((await quiet("a side branch")).out, /not main/)
})
