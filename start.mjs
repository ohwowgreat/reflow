// start.mjs — what the "Start Reflow" files run: install what is missing, start
// the app, and open it. Nothing outside Node itself is imported before the
// install, and nothing here may need a recent Node before it has been checked.

import { spawn } from "node:child_process"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { isRunning } from "./app-port.mjs"
import { checkNode, installMissing } from "./make-ready.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 4600)
const windows = process.platform === "win32"
process.chdir(HERE)

checkNode()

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
  installMissing()
  const waiting = setInterval(async () => {
    if (!(await isRunning(PORT))) return
    clearInterval(waiting)
    openBrowser()
  }, 300)
  waiting.unref()
  await import("./server.mjs")
}
