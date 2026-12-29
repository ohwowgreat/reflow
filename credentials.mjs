// credentials.mjs — where the API key comes from, decided in exactly one place.
//
// The setup wizard offers to store the key in the macOS Keychain, which is the
// right place for it: not in the repo, not in a dotfile, not in shell history.
// But a key in the Keychain is invisible to a plain `node sync.mjs`, and the
// failure it produces ("no credentials found") reads like the teacher never
// entered one. They did. Nothing was reading it back.
//
// So every entry point resolves the key through here: the CLI, the local app,
// the daily auto-sync, and doctor. If they disagreed, doctor would report a
// healthy install that cannot publish.
//
// Order: the environment wins (an explicit export is a deliberate override),
// then the Keychain, then a local .env file.

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { chmod, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { UserError } from "./user-error.mjs"

const HERE = import.meta.dirname
const cache = new Map()

// Off for tests, which must neither find a teacher's real key nor replace it.
const hasKeychain = () => process.platform === "darwin" && process.env.REFLOW_KEYCHAIN !== "off"

function fromKeychain(name) {
  if (!hasKeychain()) return null
  try {
    return (
      execFileSync("security", ["find-generic-password", "-s", name, "-w"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null
    )
  } catch {
    return null // not stored, or the user declined the Keychain prompt
  }
}

function fromDotEnv(name) {
  try {
    const line = readFileSync(join(HERE, ".env"), "utf8")
      .split("\n")
      .find((l) => l.trim().startsWith(`${name}=`))
    if (!line) return null
    return (
      line
        .slice(line.indexOf("=") + 1)
        .trim()
        .replace(/^["']|["']$/g, "") || null
    )
  } catch {
    return null
  }
}

// Returns { key, where } — `where` is for messages to the teacher, so they can
// tell "I never set one" from "it is set somewhere I did not expect".
export function resolveKey(name) {
  if (!name) return { key: null, where: null }
  // Only hits are cached. The setup wizard stores a key partway through its own
  // run, and a cached miss would hide it from the build that follows.
  const hit = cache.get(name)
  if (hit?.key) return hit

  let out = { key: null, where: null }
  if (process.env[name]) out = { key: process.env[name], where: "the environment" }
  else {
    const kc = fromKeychain(name)
    if (kc) out = { key: kc, where: "your Keychain" }
    else {
      const de = fromDotEnv(name)
      if (de) out = { key: de, where: ".env" }
    }
  }

  // Publish it to the environment as well: the Anthropic SDK resolves
  // ANTHROPIC_API_KEY on its own, and a child process spawned by the app or by
  // launchd inherits it from here rather than finding nothing.
  if (out.key && !process.env[name]) process.env[name] = out.key

  cache.set(name, out)
  return out
}

// Keeps a key where resolveKey will find it, from now on and after a restart.
// Returns the place, in the same words.
export async function saveKey(name, value, file = join(HERE, ".env")) {
  const key = String(value ?? "").trim()
  if (!key || /[\s"']/.test(key))
    throw new UserError("That does not look like a key. Copy it again, on its own.")
  let where = ".env"
  if (hasKeychain()) {
    const args = ["-U", "-a", process.env.USER ?? "", "-s", name, "-w", key]
    try {
      execFileSync("security", ["add-generic-password", ...args], { stdio: "ignore" })
    } catch {
      // Not passed on: the original message quotes the command, key and all.
      throw new UserError("Your Keychain did not accept the key. Unlock it and try again.")
    }
    where = "your Keychain"
  } else await saveToDotEnv(file, name, key)
  process.env[name] = key
  cache.set(name, { key, where })
  return where
}

// Where there is no Keychain. Other settings in the file stay as they are, and
// only this account can read it.
export async function saveToDotEnv(file, name, key) {
  const existing = await readFile(file, "utf8").catch((err) => {
    if (err.code === "ENOENT") return ""
    throw err
  })
  const lines = existing.split(/\r?\n/).filter((l) => !l.trim().startsWith(`${name}=`))
  while (lines.length && !lines.at(-1).trim()) lines.pop()
  await writeFile(file, [...lines, `${name}=${key}`, ""].join("\n"), { mode: 0o600 })
  await chmod(file, 0o600)
}
