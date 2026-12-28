#!/usr/bin/env node
// put-online.mjs — the last step of the loop, spoken in plain language.
//
// "Commit and push" is the one instruction the app used to leave in a README,
// and it is exactly the step a teacher has no mental model for. This wraps it:
// save a snapshot of the build, send it to the host, say what happened. The
// app streams this output into the Publish tab.
//
// It stays honest about failure: a push that fails says so and exits nonzero,
// and the site keeps serving the previous version, which is the fail-closed
// behavior everything else here follows.

import { execFileSync, spawnSync } from "node:child_process"
import { join } from "node:path"
import { buildState } from "./build-state.mjs"
import { CONFIG_PATH, loadConfig } from "./config.mjs"
import { hasGitIdentity, IDENTITY_COMMANDS } from "./git-identity.mjs"
import { sendProblem } from "./host-visibility.mjs"

const HERE = import.meta.dirname
const git = (args) =>
  execFileSync("git", args, {
    cwd: HERE,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
const quiet = (args) => {
  try {
    return git(args)
  } catch {
    return null
  }
}

if (quiet(["rev-parse", "--is-inside-work-tree"]) !== "true") {
  console.log("This folder is not set up for putting a site online (it is not a git repository).")
  console.log("The README's hosting section covers the one-time setup.")
  process.exit(1)
}

const remote = quiet(["remote", "get-url", "origin"])
if (!remote) {
  console.log("No online destination is connected yet.")
  console.log("This is a one-time setup: create a repository on your host and connect it,")
  console.log("then this button does the rest every time. The README walks through it.")
  process.exit(1)
}

// Everything that can refuse comes before the snapshot, not just before the
// send: a refusal should leave nothing half done.
let cfg
try {
  cfg = await loadConfig()
} catch (err) {
  console.log("The settings file has a problem, so nothing was sent:")
  console.log(err.message)
  process.exit(1)
}

// Sending an old build is how a page that was taken down stays up.
const { needsBuild } = await buildState({
  vault: cfg.vault,
  content: join(HERE, "content"),
  configPath: CONFIG_PATH,
})
if (needsBuild) {
  console.log("Your pages have changed since the last build, so nothing was sent.")
  console.log("Build the site first, then put it online.")
  process.exit(1)
}

const problem = await sendProblem({
  remote: quiet(["remote", "get-url", "--push", "origin"]) ?? remote,
  password: cfg.site.password,
})
if (problem) {
  for (const line of problem) console.log(line)
  process.exit(1)
}

const branch = quiet(["rev-parse", "--abbrev-ref", "HEAD"]) ?? "main"

// 1. Snapshot whatever the build produced.
const dirty = quiet(["status", "--porcelain"]) ?? ""
if (dirty && !hasGitIdentity(HERE)) {
  console.log("Git needs a name to put on what it saves, so nothing was sent.")
  console.log("In a terminal, run these two lines once, with your own name and email:")
  for (const line of IDENTITY_COMMANDS) console.log(`  ${line}`)
  console.log("Then press Put it online again.")
  process.exit(1)
}
if (dirty) {
  console.log("Saving a snapshot of this build…")
  git(["add", "-A"])
  git(["commit", "-m", "publish: site update from the app"])
  console.log("Saved.")
} else {
  console.log("Nothing new to save since the last snapshot.")
}

// 2. Anything to send? (No upstream yet counts as yes: first send sets it up.)
const upstream = quiet(["rev-parse", "--abbrev-ref", "@{u}"])
const ahead = upstream ? Number(quiet(["rev-list", "--count", "@{u}..HEAD"]) ?? 0) : 1

if (!dirty && ahead === 0) {
  console.log("Everything is already online.")
  process.exit(0)
}

// 3. Send. Progress streams through; credentials are the teacher's own git
// setup and never pass through this app.
console.log(`Sending to your site host (${remote.replace(/\.git$/, "")})…`)
const push = spawnSync("git", upstream ? ["push"] : ["push", "--set-upstream", "origin", branch], {
  cwd: HERE,
  stdio: ["ignore", "inherit", "inherit"],
})
if (push.status !== 0) {
  console.log("")
  console.log("The send failed, so nothing changed online: students still see the previous")
  console.log("version. The lines above say why; the usual causes are no internet or the")
  console.log("host asking you to sign in to git again.")
  process.exit(1)
}

console.log("")
console.log("Done. Your host is rebuilding the site now; give it a minute or two.")
