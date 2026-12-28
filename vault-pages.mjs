// vault-pages.mjs — reading and writing one vault page on the teacher's behalf.
//
// The app is not the only thing that writes these files. Obsidian has them
// open, a sync client moves them between machines, and the planning agent
// rewrites them. So a write from the app says which text it started from, and is
// refused if the page holds something else by the time it arrives. Whoever saved
// second used to win without either side being told.

import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { UserError } from "./user-error.mjs"

// Pages saved on Windows end their lines with CRLF. Everything downstream
// matches on \n, so a page is read as \n and written back as it was found.
export const toLf = (raw) => raw.replace(/\r\n/g, "\n")

export function splitFrontmatter(raw) {
  const m = toLf(raw).match(/^---\n([\s\S]*?)\n---\n/)
  const text = toLf(raw)
  return { fm: m?.[1] ?? "", body: m ? text.slice(m[0].length) : text, fmLen: m?.[0].length ?? 0 }
}

// Names the text the teacher was looking at. The body only: saving never
// touches the frontmatter, so a change there is not a conflict.
export const bodyVersion = (body) =>
  createHash("sha256").update(toLf(body)).digest("hex").slice(0, 16)

export async function readPage(full) {
  const raw = await readFile(full, "utf8").catch((err) => {
    if (err.code !== "ENOENT") throw err
    throw new UserError("That page is no longer in your vault. It may have been moved.", 404)
  })
  const { fm, body, fmLen } = splitFrontmatter(raw)
  return { fm, body, hasFrontmatter: fmLen > 0, version: bodyVersion(body), crlf: /\r\n/.test(raw) }
}

async function change(full, version, edit) {
  if (typeof version !== "string" || !version)
    throw new UserError("The request did not say which version of the page it was for.")
  const page = await readPage(full)
  if (!page.hasFrontmatter)
    throw new UserError("This page has no settings block (---) at the top, so it was left alone.")
  if (page.version !== version)
    throw new UserError("This page changed on disk after you opened it. Nothing was saved.", 409, {
      current: { body: page.body, version: page.version },
    })
  const { fm, body } = edit(page)
  const text = `---\n${fm}\n---\n${body}`
  await writeFile(full, page.crlf ? text.replace(/\n/g, "\r\n") : text)
  return bodyVersion(body)
}

// Sets or clears a single key and touches nothing else. This is the action the
// safety model rests on, so it too needs the version: approving a page means
// approving the text that was on the screen.
export const setApproval = (full, approve, version) =>
  change(full, version, ({ fm, body }) => {
    const rest = fm
      .split("\n")
      .filter((l) => !/^publish:/.test(l))
      .join("\n")
    return { fm: approve ? `publish: public\n${rest}` : rest, body }
  })

export async function saveBody(full, body, version) {
  if (typeof body !== "string") throw new UserError("There was no text to save.")
  return change(full, version, ({ fm }) => ({ fm, body: toLf(body).replace(/\s*$/, "\n") }))
}
