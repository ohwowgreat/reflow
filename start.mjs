// start.mjs — what the "Start Reflow" files run: install what is missing, start
// the app, and open it. Nothing outside Node itself is imported before the
// install, and nothing here may need a recent Node before it has been checked.

import { spawn, spawnSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { isRunning } from "./app-port.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 4600)
const windows = process.platform === "win32"
process.chdir(HERE)

if (Number(process.versions.node.split(".")[0]) < 22) {
  console.log(`\n  Reflow needs Node 22 or newer. This computer has ${process.versions.node}.`)
  console.log("  Get the current version from https://nodejs.org, then start Reflow again.\n")
  process.exit(1)
}

function openBrowser() {
  const url = `http://localhost:${PORT}`
  if (process.env.REFLOW_BROWSER === "off") return console.log(`  Would open ${url}`)
  const [cmd, args] = windows
    ? ["cmd", ["/c", "start", "", url]]
    : [process.platform === "darwin" ? "open" : "xdg-open", [url]]
  // The address is on the screen too, so not being able to is no problem.
  spawn(cmd, args, { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref()
}

if (await isRunning(PORT)) {
  console.log(`\n  Reflow is already open: http://localhost:${PORT}\n`)
  openBrowser()
} else {
  // npm writes this file last, so a broken install is done again, and so is one
  // from before an update.
  const lock = join(HERE, "package-lock.json")
  const installed = join(HERE, "node_modules", ".package-lock.json")
  const current =
    existsSync(installed) &&
    (!existsSync(lock) || statSync(installed).mtimeMs >= statSync(lock).mtimeMs)
  if (!current) {
    console.log("\n  Getting Reflow ready. This happens once, and takes a few minutes.\n")
    const { status } = spawnSync("npm ci --no-audit --no-fund", { shell: true, stdio: "inherit" })
    if (status !== 0) {
      console.log(
        "\n  That did not finish. Check your internet connection and start Reflow again.\n",
      )
      process.exit(1)
    }
  }
  const waiting = setInterval(async () => {
    if (!(await isRunning(PORT))) return
    clearInterval(waiting)
    openBrowser()
  }, 300)
  waiting.unref()
  await import("./server.mjs")
}
