// Tests for setting up in the browser.
//
// Someone does this once, before they trust any of it. So: nothing half-made
// when an answer is wrong, nothing of theirs written into, a key that is only
// ever kept, and the app itself at the end of it.

import { test } from "node:test"
import assert from "node:assert/strict"
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { join } from "node:path"
import { cleanEnv, makeSite, NO_IDENTITY, startApp } from "./test-support.mjs"

const REPO = import.meta.dirname
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

// Stands in for Claude's list of models, which is how a key is checked.
async function claude() {
  const asked = []
  const server = createServer((req, res) => {
    asked.push([req.method, req.url, req.headers["x-api-key"]])
    const good = req.headers["x-api-key"] === "sk-good"
    res.writeHead(good ? 200 : 401, { "content-type": "application/json" })
    res.end(
      JSON.stringify(
        good
          ? { type: "model", id: "claude-opus-4-8", display_name: "x", created_at: "2026-01-01" }
          : {
              type: "error",
              error: { type: "authentication_error", message: "invalid x-api-key" },
            },
      ),
    )
  })
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready))
  return { asked, server, url: `http://127.0.0.1:${server.address().port}` }
}

// A copy as it is downloaded, on a computer with nothing else on it.
async function fresh(t, { keepVault = false } = {}) {
  const s = await makeSite()
  await writeFile(s.configPath, await readFile(join(REPO, "wiki-site.config.json"), "utf8"))
  if (!keepVault) await rm(s.vaultRoot, { recursive: true })
  const home = join(s.root, "home")
  await mkdir(join(home, "Documents"), { recursive: true })
  const api = await claude()
  const app = await startApp(s.site, {
    ...NO_IDENTITY,
    HOME: home,
    USERPROFILE: home,
    ANTHROPIC_BASE_URL: api.url,
  })
  t.after(async () => {
    await app.stop()
    api.server.close()
    await rm(s.root, { recursive: true, force: true, maxRetries: 10 })
  })
  const opened = async () => {
    for (let i = 0; i < 100; i++) {
      const state = await app.get("/api/state").catch(() => null)
      if (state?.status === 200 && !state.data.settingUp) return state.data
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error(`the app did not take over:\n${app.log()}`)
  }
  return { ...s, home, api, app, opened }
}

test("a school and a class are enough, and the app follows on", async (t) => {
  const { app, api, home, site, opened } = await fresh(t)
  const page = await app.get("/")
  assert.match(page.data, /Set up Reflow/)
  assert.match(page.data, /--accent/, "the app's own styles")
  const { data } = await app.get("/api/setup")
  assert.deepEqual([data.found, data.hasKey], [[], false])
  assert.equal(data.folder, join(home, "Documents", "Courses"))

  // What is missing is said, and nothing is made.
  for (const [input, says] of [
    [{ classes: [{ name: "Biology" }] }, /school's name is needed/],
    [{ school: "S", classes: [{ name: " " }] }, /Name at least one class/],
    [{ school: "S", classes: [{ name: "A|B" }] }, /Leave out/],
    [{ school: "S", classes: [{ name: "Art" }], termStart: "2026-02-31" }, /not a date/],
    [{ school: "S", classes: [{ name: "Art" }], key: "sk-bad" }, /does not recognise that key/],
    [{ existing: home }, /not a Reflow folder/],
  ]) {
    const res = await app.post("/api/setup", input)
    assert.equal(res.status, 400)
    assert.match(res.data.error, says)
  }
  assert.deepEqual(await readdir(join(home, "Documents")), [])
  assert.equal(await exists(join(site, ".env")), false)

  const done = await app.post("/api/setup", {
    school: "Sample School",
    classes: [
      { name: "Ways of Seeing", cohort: "Grade 10", type: "studio" },
      { name: "World of Science" },
      { name: "生物" },
    ],
    key: " sk-good\n",
  })
  assert.equal(done.status, 200, JSON.stringify(done.data))
  assert.deepEqual(done.data.classes, ["Ways of Seeing", "World of Science", "生物"])
  assert.doesNotMatch(JSON.stringify(done.data), /sk-good/)

  const state = await opened()
  assert.deepEqual(
    state.courses.map((c) => c.dir),
    ["classes/wos", "classes/wos-2", "classes/class-3"],
  )
  assert.deepEqual(state.unfinished, { dates: true, key: false })
  assert.ok(state.pages.every((p) => !p.approved))
  assert.match(await readFile(join(site, ".env"), "utf8"), /^ANTHROPIC_API_KEY=sk-good$/m)
  assert.doesNotMatch(await readFile(join(site, "wiki-site.config.json"), "utf8"), /sk-good/)
  // Only ever asked whether the key works, which is free.
  assert.ok(api.asked.every(([method, url]) => method === "GET" && url.startsWith("/v1/models/")))
  assert.doesNotMatch(app.log(), /sk-/)
})

test("a folder already in use is used, or left alone", async (t) => {
  const { app, home, vaultRoot, wiki, opened } = await fresh(t, { keepVault: true })
  const mine = join(home, "Documents", "Courses")
  await mkdir(mine)
  await writeFile(join(mine, "letter.txt"), "mine")
  const { data } = await app.get("/api/setup")
  assert.deepEqual(data.found, [{ wiki, folder: vaultRoot, classes: ["Biology"] }])
  assert.equal(data.folder, join(home, "Documents", "Courses 2"))
  const refused = await app.post("/api/setup", {
    school: "S",
    classes: [{ name: "Art" }],
    folder: mine,
  })
  assert.equal(refused.status, 409)
  assert.deepEqual(await readdir(mine), ["letter.txt"])

  const before = await readFile(join(wiki, "index.md"), "utf8")
  assert.equal((await app.post("/api/setup", { existing: vaultRoot })).status, 200)
  const state = await opened()
  assert.equal(state.vaultRoot, vaultRoot)
  assert.deepEqual(state.unfinished, { dates: false, key: true })
  assert.equal(await readFile(join(wiki, "index.md"), "utf8"), before)
})

test("another website cannot set it up", async (t) => {
  const { app, home } = await fresh(t)
  const res = await fetch(app.base + "/api/setup", {
    method: "POST",
    headers: { origin: "https://example.com" },
    body: JSON.stringify({ school: "S", classes: [{ name: "Art" }] }),
  })
  assert.equal(res.status, 403)
  assert.deepEqual(await readdir(join(home, "Documents")), [])
})

test("the double-click file starts the app", async (t) => {
  const { app, site } = await fresh(t)
  const windows = process.platform === "win32"
  const name = windows ? "Start Reflow.bat" : "Start Reflow.command"
  const { cp } = await import("node:fs/promises")
  await cp(join(REPO, name), join(site, name))
  // The app is open already, so this finds it and opens the browser again.
  const out = await new Promise((done) =>
    execFile(
      windows ? `"${join(site, name)}"` : join(site, name),
      [],
      {
        shell: windows,
        cwd: site,
        env: cleanEnv({ REFLOW_BROWSER: "off", PORT: new URL(app.base).port }),
      },
      (err, stdout, stderr) => done(`${err ?? ""}${stdout}${stderr}`),
    ),
  )
  assert.match(out, /already open/)
  assert.match(out, /Would open http:\/\/localhost/)
})
