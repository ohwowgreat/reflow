// make-ready.mjs — check Node and install what is missing, before anything else
// is imported. For the files a teacher double-clicks. Nothing here may need a
// recent Node before it has been checked.

import { spawnSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))

export function checkNode() {
  if (Number(process.versions.node.split(".")[0]) >= 22) return
  console.log(`\n  Reflow needs Node 22 or newer. This computer has ${process.versions.node}.`)
  console.log("  Get the current version from https://nodejs.org, then try again.\n")
  process.exit(1)
}

export function installMissing() {
  // npm writes this file last, so a broken install is done again, and so is one
  // from before an update.
  const lock = join(HERE, "package-lock.json")
  const installed = join(HERE, "node_modules", ".package-lock.json")
  const current =
    existsSync(installed) &&
    (!existsSync(lock) || statSync(installed).mtimeMs >= statSync(lock).mtimeMs)
  if (current) return
  console.log("\n  Getting Reflow ready. This happens once, and takes a few minutes.\n")
  const { status } = spawnSync("npm ci --no-audit --no-fund", {
    shell: true,
    stdio: "inherit",
    cwd: HERE,
  })
  if (status === 0) return
  console.log("\n  That did not finish. Check your internet connection and try again.\n")
  process.exit(1)
}
