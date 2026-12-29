// test-support.mjs — a whole deployment in a temporary folder, for tests that
// need the real thing: the server and the publish scripts read and write beside
// themselves, so running the checked-out copies would touch the real site.

import { cp, mkdtemp, readdir, readFile, realpath, symlink, writeFile } from "node:fs/promises"
import { execFileSync, spawn } from "node:child_process"
import { createServer } from "node:net"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { scaffoldVault } from "./vault-init.mjs"

const REPO = import.meta.dirname

export const tempDir = async () => realpath(await mkdtemp(join(tmpdir(), "reflow-test-")))

export async function makeSite({ files = [], config = {} } = {}) {
  const root = await tempDir()
  const site = join(root, "site")
  const names = (await readdir(REPO)).filter((f) => /\.mjs$/.test(f) && !/\.test\.mjs$/.test(f))
  for (const name of [...names, "ui", "vault-templates", "site-home.md", "package.json", ...files])
    await cp(join(REPO, name), join(site, name), {
      recursive: true,
      filter: (from) => !from.includes(".quartz-cache"),
    })
  // "junction" is what lets this work on Windows without administrator rights.
  await symlink(join(REPO, "node_modules"), join(site, "node_modules"), "junction")
  await writeFile(
    join(site, ".gitignore"),
    (await readFile(join(REPO, ".gitignore"), "utf8")) + "\nnode_modules\n",
  )

  const vaultRoot = join(root, "vault")
  await scaffoldVault(
    vaultRoot,
    {
      school: "Sample School",
      spelling: "US",
      termName: "Fall 2026",
      termStart: "2026-09-01",
      termEnd: "2026-12-18",
      holidays: [{ label: "Fall break", from: "2026-10-05", to: "2026-10-09" }],
      bellSchedule: "",
      framework: [
        { name: "Attainment", weight: "60%" },
        { name: "Homework", weight: "40%" },
      ],
      noticeRule: "One week ahead",
      courses: [
        { name: "Biology", code: "bio", type: "studio", cohort: "Grade 10", meets: "Wed P1" },
      ],
    },
    { git: false },
  )
  const wiki = join(vaultRoot, "wiki")
  const configPath = join(site, "wiki-site.config.json")
  await writeFile(
    configPath,
    JSON.stringify({
      site: { title: "Sample courses", baseUrl: "example.test", password: true, spelling: "US" },
      vault: wiki,
      courses: [{ dir: "classes/bio", name: "Biology", cohort: "Grade 10" }],
      provider: { kind: "anthropic", model: "claude-opus-4-8" },
      ...config,
    }),
  )
  const page = async (rel, body, { live = true } = {}) => {
    const text = `---\n${live ? "publish: public\n" : ""}title: ${rel.split("/").pop().replace(".md", "")}\n---\n${body}`
    await writeFile(join(wiki, rel), text)
  }
  return { root, site, vaultRoot, wiki, configPath, page }
}

// No credentials, no overrides: a test must behave the same on a machine that
// has a real key and one that has none.
export const cleanEnv = (extra = {}) => {
  // Never the real Keychain: a saved test key would replace the teacher's own.
  const env = { ...process.env, REFLOW_KEYCHAIN: "off", ...extra }
  for (const k of ["ANTHROPIC_API_KEY", "REFRAME", "DATECHECK", "PUBLIC_REPO", "VAULT", "OUT"])
    if (!(k in extra)) delete env[k]
  return env
}

// Git as it is the day it is installed: nobody has told it their name.
export const NO_IDENTITY = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(tmpdir(), "reflow-no-such-gitconfig"),
  // Some machines would guess one from the login name.
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "user.useConfigOnly",
  GIT_CONFIG_VALUE_0: "true",
}

// Runs a script to its end: {code, out}, never throwing on a nonzero exit.
export const run = (site, script, env = {}, args = []) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [join(site, script), ...args], {
      cwd: site,
      env: cleanEnv(env),
    })
    let out = ""
    child.stdout.on("data", (c) => (out += c))
    child.stderr.on("data", (c) => (out += c))
    child.on("close", (code) => done({ code, out }))
  })

export const git = (cwd, ...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "commit.gpgsign=false",
    ].concat(args),
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim()

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })

export async function startApp(site, env = {}) {
  const port = await freePort()
  const child = spawn(process.execPath, [join(site, "server.mjs")], {
    cwd: site,
    env: cleanEnv({ PORT: String(port), ...env }),
  })
  let log = ""
  await new Promise((ready, fail) => {
    const seen = (c) => {
      log += c
      if (log.includes("Ctrl-C to stop")) ready()
    }
    child.stdout.on("data", seen)
    child.stderr.on("data", seen)
    child.on("close", () => fail(new Error(`the app did not start:\n${log}`)))
  })
  const base = `http://127.0.0.1:${port}`
  const call = async (path, options) => {
    const res = await fetch(base + path, options)
    const text = await res.text()
    let data = text
    if (/json/.test(res.headers.get("content-type") ?? "")) data = JSON.parse(text)
    return { status: res.status, data }
  }
  return {
    base,
    get: (path) => call(path),
    post: (path, body) => call(path, { method: "POST", body: JSON.stringify(body ?? {}) }),
    upload: (course, name, body) =>
      call("/api/upload?" + new URLSearchParams({ course, name }), { method: "POST", body }),
    log: () => log,
    stop: () =>
      new Promise((done) => {
        child.removeAllListeners("close")
        child.on("close", done)
        child.kill()
      }),
  }
}
