// source-text.mjs — the words in one of the teacher's source files.
//
// Read here, on this machine, so only text is ever sent to the model and the
// teacher can be told how much. Each file is opened in a process of its own: a
// damaged or enormous PDF can then fail, or run out of time, without taking the
// app with it.

import { execFile } from "node:child_process"
import { readFile, stat } from "node:fs/promises"
import { extname } from "node:path"
import { fileURLToPath } from "node:url"
import { isMain } from "./paths.mjs"

const PLAIN = [".txt", ".md", ".csv", ".html", ".htm"]
export const READABLE = [".pdf", ".docx", ...PLAIN]
export const canRead = (name) => READABLE.includes(extname(name).toLowerCase())

const MAX_FILE = 100 * 1024 * 1024
const TIME_LIMIT = 45_000

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes)
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder("windows-1252").decode(bytes) // an older Windows export
  }
}

async function extract(file) {
  const ext = extname(file).toLowerCase()
  const bytes = await readFile(file)
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf")
    const pdf = await getDocumentProxy(new Uint8Array(bytes), {
      verbosity: 0,
      maxImageSize: 16_777_216,
    })
    const { text, totalPages } = await extractText(pdf)
    const words = text.join("").replace(/\s/g, "").length
    if (words < totalPages * 20)
      return {
        problem: "This PDF is pictures of pages, such as a scan, so it has no text to read.",
      }
    return { text: text.map((t, i) => `[page ${i + 1}]\n${t.trim()}`).join("\n\n") }
  }
  if (ext === ".docx") {
    const { default: mammoth } = await import("mammoth")
    // HTML, because a schedule is usually a table and plain text loses which
    // cell was in which column. Pictures are left out.
    const { value } = await mammoth.convertToHtml(
      { buffer: bytes },
      { convertImage: mammoth.images.imgElement(async () => ({ src: "" })) },
    )
    return { text: value.replace(/<img[^>]*>/g, "").replace(/<\/(p|tr|li|h\d|table)>/g, "$&\n") }
  }
  return { text: decode(bytes).replace(/^\uFEFF/, "") }
}

const complaint = (err) =>
  err?.name === "PasswordException"
    ? "This PDF is locked with a password. Save an unlocked copy and add that."
    : "This file could not be read. It may be damaged, or not really the kind its name says."

// → {text} or {problem}, the reason in words for the teacher.
export async function sourceText(file) {
  if (!canRead(file)) return { problem: "Only PDF, Word (.docx) and text files can be read." }
  const at = await stat(file).catch(() => null)
  if (!at) return { problem: "This file is no longer in your vault." }
  if (at.size > MAX_FILE) return { problem: "This file is too big to read (over 100 MB)." }
  const { err, out } = await new Promise((done) =>
    execFile(
      process.execPath,
      [fileURLToPath(import.meta.url), file],
      { timeout: TIME_LIMIT, maxBuffer: 256 * 1024 * 1024, encoding: "utf8" },
      (err, out) => done({ err, out }),
    ),
  )
  if (err?.killed) return { problem: "This file took too long to read." }
  try {
    const got = JSON.parse(out.slice(out.lastIndexOf("\u0002") + 1))
    if (got.text !== undefined && !got.text.trim()) return { problem: "This file is empty." }
    return got
  } catch {
    return { problem: complaint(null) }
  }
}

if (isMain(import.meta.url)) {
  const got = await extract(process.argv[2]).catch((err) => ({ problem: complaint(err) }))
  // Marked, because a PDF library may have had something to say first.
  process.stdout.write("\u0002" + JSON.stringify(got), () => process.exit(0))
}
