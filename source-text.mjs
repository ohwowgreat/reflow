// source-text.mjs — the words in one of the teacher's source files.
//
// Read here, on this machine, so the teacher can be told exactly what would be
// sent. Each file is opened in a process of its own: a damaged or enormous PDF
// can then fail, or run out of time, without taking the app with it.
//
// A scan or a photo has no words to find, only pictures of them. This file says
// which pages those are and makes the pictures; page-pictures.mjs has the model
// copy them out.

import { execFile } from "node:child_process"
import { readFile, stat } from "node:fs/promises"
import { extname } from "node:path"
import { fileURLToPath } from "node:url"
import { isMain } from "./paths.mjs"

const PLAIN = [".txt", ".md", ".csv", ".html", ".htm"]
const PHOTO = [".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"]
const READABLE = [".pdf", ".docx", ".pptx", ...PLAIN, ...PHOTO]
const typeOf = (name) => extname(name).toLowerCase()
export const canRead = (name) => READABLE.includes(typeOf(name))

const INSTEAD = {
  ".heic": "Save this photo as a JPEG first",
  ".heif": "Save this photo as a JPEG first",
  ".doc": "Save it as .docx or PDF first",
  ".rtf": "Save it as .docx or PDF first",
  ".odt": "Save it as .docx or PDF first",
  ".pages": "Export it as a PDF first",
  ".ppt": "Save it as .pptx or PDF first",
  ".odp": "Save it as .pptx or PDF first",
  ".key": "Export it as a PDF first",
  ".xls": "Save the sheet as CSV first",
  ".xlsx": "Save the sheet as CSV first",
  ".numbers": "Export the sheet as CSV first",
}
// What to do about a file that cannot be read, or null if it can.
export const cannotRead = (name) =>
  canRead(name) ? null : (INSTEAD[typeOf(name)] ?? "This kind of file cannot be read")

const MAX_FILE = 100 * 1024 * 1024
const TIME_LIMIT = 45_000
export const MAX_PICTURES = 40 // pages, in one file
const LONG_SIDE = 2000 // pixels: small print stays legible

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes)
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder("windows-1252").decode(bytes) // an older Windows export
  }
}

// ── PDF ─────────────────────────────────────────────────────────────────────

async function openPdf(bytes) {
  const { getDocumentProxy } = await import("unpdf")
  return getDocumentProxy(new Uint8Array(bytes), { verbosity: 0, maxImageSize: 67_108_864 })
}

// Which pages can only be read by looking at them. A page with a fair amount of
// text is taken at its word, including a scan some other program has already
// read. A nearly empty one is a picture if an image fills it, whatever the
// scanning app stamped on top, or if it is drawn: handwriting from a tablet.
async function picturePages(pdf, texts) {
  const { inspectPages, getResolvedPDFJS } = await import("unpdf")
  const sparse = texts.flatMap((t, i) => (t.replace(/\s/g, "").length < 100 ? [i + 1] : []))
  if (!sparse.length) return []
  const { OPS } = await getResolvedPDFJS()
  const { pages } = await inspectPages(pdf, { pages: sparse })
  const found = []
  for (const [i, n] of sparse.entries()) {
    const { imageCoverage, textLength } = pages[i]
    if (imageCoverage > (textLength < 20 ? 0.1 : 0.5)) found.push(n)
    else if (textLength < 20) {
      const { fnArray } = await (await pdf.getPage(n)).getOperatorList()
      if (fnArray.filter((op) => op === OPS.constructPath).length > 20) found.push(n)
    }
  }
  return found
}

async function readPdf(bytes) {
  const { extractText } = await import("unpdf")
  const pdf = await openPdf(bytes)
  const { text } = await extractText(pdf)
  const pages = text.map((t) => t.trim())
  return { pages, pictures: await picturePages(pdf, pages) }
}

async function drawPdf(bytes, numbers) {
  const { renderPageAsImage } = await import("unpdf")
  const pdf = await openPdf(bytes)
  const drawn = []
  for (const n of numbers) {
    const { width, height } = (await pdf.getPage(n)).getViewport({ scale: 1 })
    const image = await renderPageAsImage(pdf, n, {
      canvasImport: () => import("@napi-rs/canvas"),
      scale: LONG_SIDE / Math.max(width, height),
      format: "jpeg",
      quality: 0.8,
    })
    drawn.push(Buffer.from(image).toString("base64"))
  }
  return drawn
}

// ── Photos ──────────────────────────────────────────────────────────────────

async function readPhoto(file) {
  const { default: sharp } = await import("sharp")
  const { pages, format } = await sharp(file).metadata()
  const count = format === "tiff" ? (pages ?? 1) : 1 // a scanner's TIFF can hold several
  return { pages: Array(count).fill(""), pictures: Array.from({ length: count }, (_, i) => i + 1) }
}

// Drawn again rather than passed on, which also leaves behind what a phone
// writes into a photo: where it was taken, when, and on what.
async function drawPhoto(file, numbers) {
  const { default: sharp } = await import("sharp")
  return Promise.all(
    numbers.map(async (n) => {
      const image = await sharp(file, { page: n - 1 })
        .rotate()
        .resize(LONG_SIDE, LONG_SIDE, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#fff" })
        .jpeg({ quality: 80 })
        .toBuffer()
      return image.toString("base64")
    }),
  )
}

// ── Slides ──────────────────────────────────────────────────────────────────

const unescapeXml = (s) =>
  s
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")

// The words of one slide in the order they are stored, a line per paragraph and
// a line per table row. PowerPoint writes this XML itself, so its shape is fixed.
function slideWords(xml) {
  const plain = xml.replace(/<a:fld\b[^>]*type="slidenum"[\s\S]*?<\/a:fld>/g, "")
  let out = ""
  let inCell = false
  for (const [tag, words] of plain.matchAll(
    /<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>|<a:br\b[^>]*>|<\/a:p>|<a:tc\b[^>]*>|<\/a:tc>|<\/a:tr>/g,
  )) {
    if (words !== undefined) out += unescapeXml(words)
    else if (tag.startsWith("<a:tc")) inCell = true
    else if (tag === "</a:tc>") {
      inCell = false
      out = `${out.trimEnd()} | `
    } else if (tag === "</a:tr>") out = `${out.replace(/ \| $/, "")}\n`
    else out += inCell ? " " : "\n"
  }
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n")
}

async function readSlides(bytes) {
  const { default: JSZip } = await import("jszip")
  const zip = await JSZip.loadAsync(bytes)
  const xml = async (path) => (await zip.file(path)?.async("string")) ?? ""
  // A part's links to others, as {id: path}, resolved from the ppt/ folder.
  const linksFrom = async (path) => {
    const at = path.lastIndexOf("/")
    const rels = await xml(`${path.slice(0, at)}/_rels${path.slice(at)}.rels`)
    return [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([r]) => {
      const target = r.match(/\bTarget="([^"]*)"/)?.[1] ?? ""
      return {
        id: r.match(/\bId="([^"]*)"/)?.[1],
        path: new URL(target, `file:///${path}`).pathname.slice(1),
      }
    })
  }
  const show = await xml("ppt/presentation.xml")
  if (!show) return { problem: complaint(null) }
  const links = await linksFrom("ppt/presentation.xml")
  const slides = []
  let pictures = 0
  let spoken = 0
  for (const [, id] of show.matchAll(/<p:sldId\b[^>]*\br:id="([^"]*)"/g)) {
    const path = links.find((l) => l.id === id)?.path
    const slide = path ? await xml(path) : ""
    const words = slideWords(slide)
    const picture = words.replace(/\s/g, "").length < 20 && /<p:pic\b/.test(slide)
    if (picture) pictures++
    const notesPath =
      path && (await linksFrom(path)).find((l) => /notesSlides\//.test(l.path))?.path
    // The notes page also repeats the slide; only its body is what was typed.
    const notes = notesPath
      ? [...(await xml(notesPath)).matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)]
          .filter(([sp]) => /<p:ph\b[^>]*type="body"/.test(sp))
          .map(([sp]) => slideWords(sp))
          .join("\n")
      : ""
    if (notes) spoken++
    slides.push(
      [
        `[slide ${slides.length + 1}${/<p:sld\b[^>]*\bshow="0"/.test(slide) ? ", hidden" : ""}]`,
        words,
        picture ? "(This slide is mostly a picture, which is not included.)" : "",
        notes ? `Speaker notes: ${notes}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
  }
  if (slides.length && pictures === slides.length && !spoken)
    return { problem: "Its slides are pictures. Save it as a PDF and add that to have them read." }
  if (!slides.length) return { text: "" }
  const remarks = [
    spoken ? "Speaker notes are included." : "",
    pictures
      ? `${pictures} ${pictures === 1 ? "slide is a picture and is" : "slides are pictures and are"} left out. Save it as a PDF to have ${pictures === 1 ? "it" : "them"} read.`
      : "",
  ]
  return { text: slides.join("\n\n"), remark: remarks.filter(Boolean).join(" ") || undefined }
}

// ── Any of them ─────────────────────────────────────────────────────────────

export const joinPages = (pages) => pages.map((t, i) => `[page ${i + 1}]\n${t.trim()}`).join("\n\n")

async function extract(file) {
  const ext = typeOf(file)
  if (PHOTO.includes(ext)) return readPhoto(file)
  const bytes = await readFile(file)
  if (ext === ".pptx") return readSlides(bytes)
  if (ext === ".pdf") {
    const { pages, pictures } = await readPdf(bytes)
    if (pictures.length) return { pages, pictures }
    return { text: pages.some(Boolean) ? joinPages(pages) : "" }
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

// Opens the file in its own process: all of it, or pictures of some pages.
async function apart(file, ...numbers) {
  const { err, out } = await new Promise((done) =>
    execFile(
      process.execPath,
      [fileURLToPath(import.meta.url), file, ...numbers.map(String)],
      { timeout: TIME_LIMIT, maxBuffer: 256 * 1024 * 1024, encoding: "utf8" },
      (err, out) => done({ err, out }),
    ),
  )
  if (err?.killed) return { problem: "This file took too long to read." }
  try {
    return JSON.parse(out.slice(out.lastIndexOf("\u0002") + 1))
  } catch {
    return { problem: complaint(null) }
  }
}

// → {text}, or {pages, pictures} when some pages have to be looked at (`pages`
// is the text of each, `pictures` the numbers of those), or {problem}, the
// reason in words for the teacher. `remark` is something they should know.
export async function sourceText(file) {
  if (!canRead(file)) return { problem: `${cannotRead(file)}.` }
  const at = await stat(file).catch(() => null)
  if (!at) return { problem: "This file is no longer in your vault." }
  if (at.size > MAX_FILE) return { problem: "This file is too big to read (over 100 MB)." }
  const got = await apart(file)
  if (got.text !== undefined && !got.text.trim()) return { problem: "This file is empty." }
  if (got.pictures?.length > MAX_PICTURES)
    return {
      problem: `This has ${got.pictures.length} scanned pages. Split it into parts of ${MAX_PICTURES} pages or fewer.`,
    }
  return got
}

// Pictures of the given pages, as base64 JPEGs in the same order.
export async function pagePictures(file, numbers) {
  const got = await apart(file, ...numbers)
  if (got.drawn?.length !== numbers.length) throw new Error(got.problem ?? complaint(null))
  return got.drawn
}

if (isMain(import.meta.url)) {
  const [file, ...numbers] = process.argv.slice(2)
  const job = async () => {
    if (!numbers.length) return extract(file)
    const pages = numbers.map(Number)
    return {
      drawn: PHOTO.includes(typeOf(file))
        ? await drawPhoto(file, pages)
        : await drawPdf(await readFile(file), pages),
    }
  }
  const got = await job().catch((err) => ({ problem: complaint(err) }))
  // Marked, because a PDF library may have had something to say first.
  process.stdout.write("\u0002" + JSON.stringify(got), () => process.exit(0))
}
