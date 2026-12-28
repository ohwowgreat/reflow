// paths.mjs — one spelling of a path, whatever machine this runs on.
//
// Inside the engine a page is named by its `rel`: the path below the vault,
// with forward slashes, because that is how wikilinks, the config and the site
// all spell it. Windows hands back backslashes, and every comparison against a
// rel then quietly fails: no page belongs to a course, no link resolves. So
// paths cross that border here and nowhere else.
//
// Each function takes the path flavour as a last argument so the Windows
// behaviour is testable from any machine.

import path from "node:path"
import { realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"

export const toRel = (root, file, p = path) => p.relative(root, file).split(p.sep).join("/")

// Resolve a rel that came from the browser, or null if it leaves `root`.
export function inside(root, rel, p = path) {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) return null
  // On Windows a rel never holds these: a backslash would be a second way to
  // spell "..", and a colon names a drive or a hidden stream inside a file.
  if (p.sep === "\\" && /[\\:]/.test(rel)) return null
  const full = p.join(root, rel)
  const back = p.relative(root, full)
  if (!back || back === ".." || back.startsWith(".." + p.sep) || p.isAbsolute(back)) return null
  return full
}

// The vault root holds CLAUDE.md, raw/ and wiki/; the config names the wiki/.
export const vaultRootOf = (wiki, p = path) => {
  const full = p.resolve(wiki)
  return p.basename(full) === "wiki" ? p.dirname(full) : full
}

// What the setup wizard says about a typed path, or undefined if it is usable.
export function fullPathProblem(value, p = path) {
  if (!value?.trim()) return "Required."
  if (p.isAbsolute(value.trim())) return
  return p.sep === "\\"
    ? "Needs to be a full path, like C:\\Users\\you\\Documents\\Courses"
    : "Needs to be a full path, starting with /"
}

// Was this module run directly, rather than imported by a test?
export function isMain(moduleUrl) {
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === moduleUrl
  } catch {
    return false
  }
}
