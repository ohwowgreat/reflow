// vault-find.mjs — what is already on this computer. The first-run page and the
// terminal wizard both start by looking, so a teacher is not asked for a path or
// a course list the machine can see for itself.

import { access, readFile, readdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { homedir } from "node:os"

const HERE = import.meta.dirname
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  )

// A course vault is a directory holding CLAUDE.md beside a wiki/ folder. Look
// where people actually keep them rather than making anyone type a path.
//
// Two levels deep under each root, because vaults are routinely one folder
// further in than you would guess (Documents/Vaults/Courses, Documents/Code
// Projects/thing/vault). Depth is capped at two and hidden folders are skipped,
// so this stays a fast scan of a handful of directories rather than a search of
// the whole disk.
export async function findVaults(home = homedir()) {
  const roots = [
    home,
    join(home, "Documents"),
    join(home, "Documents", "Vaults"),
    join(home, "Documents", "Obsidian"),
    dirname(HERE),
    process.cwd(),
  ]
  const found = new Set()
  const isVault = async (dir) =>
    (await exists(join(dir, "wiki"))) && (await exists(join(dir, "CLAUDE.md")))

  const scan = async (root, depth) => {
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules")
        continue
      const dir = join(root, entry.name)
      if (await isVault(dir)) found.add(join(dir, "wiki"))
      else if (depth > 0) await scan(dir, depth - 1)
    }
  }
  for (const root of new Set(roots)) await scan(root, 1)
  return [...found].sort()
}

// Courses are wiki/classes/<code>/, and each carries an overview page whose
// frontmatter title is the course's real name.
export async function findCourses(vault) {
  const courses = []
  const classesDir = join(vault, "classes")
  for (const entry of await readdir(classesDir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue
    const dir = `classes/${entry.name}`
    const overview = join(classesDir, entry.name, `${entry.name}.md`)
    let name = entry.name.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    let cohort
    const fm = await readFile(overview, "utf8").catch(() => "")
    const t = fm.match(/^title:\s*"?(.+?)"?\s*$/m)
    if (t) name = t[1]
    // "A studio course for Grade 10." → "Grade 10"
    const c = fm.match(/\bfor ([A-Z][^.,\n]{2,30}?)[.,]/)
    if (c) cohort = c[1]
    courses.push({ dir, name, ...(cohort ? { cohort } : {}) })
  }
  return courses
}

export async function findCalendarPage(vault) {
  const candidates = [
    "shared/academic-calendar.md",
    "shared/school-academic-calendar.md",
    "calendar.md",
  ]
  for (const rel of candidates) if (await exists(join(vault, rel))) return rel
  return candidates[0]
}
