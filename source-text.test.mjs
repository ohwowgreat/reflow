import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import JSZip from "jszip"
import sharp from "sharp"
import { canRead, cannotRead, pagePictures, sourceText } from "./source-text.mjs"
import { tempDir } from "./test-support.mjs"

function pdf(content) {
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>",
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ]
  let out = "%PDF-1.4\n"
  const at = objects.map((o, i) => {
    const start = out.length
    out += `${i + 1} 0 obj${o}endobj\n`
    return start
  })
  const xref = out.length
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`
  return `${out}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
}

async function docx(body) {
  const zip = new JSZip()
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  )
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  )
  zip.file(
    "word/document.xml",
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  )
  return zip.generateAsync({ type: "nodebuffer" })
}

test("a teacher's files give up their words, or say why not", async () => {
  const dir = await tempDir()
  const read = async (name, data) => {
    await writeFile(join(dir, name), data)
    return sourceText(join(dir, name))
  }
  const p = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`
  const cell = (t) => `<w:tc>${p(t)}</w:tc>`

  const [text, blank, word, broken, old, empty, other] = await Promise.all([
    read("a.pdf", pdf("BT /F 12 Tf 20 200 Td (Week 1: cells and membranes) Tj ET")),
    read("blank.pdf", pdf("0 0 100 100 re f")),
    read(
      "b.docx",
      await docx(`${p("Café")}<w:tbl><w:tr>${cell("Wk")}${cell("Topic")}</w:tr></w:tbl>`),
    ),
    read("broken.pdf", "not a pdf"),
    read("old.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9])),
    read("empty.md", " \n"),
    read("slides.key", "x"),
  ])
  assert.match(text.text, /\[page 1\]\nWeek 1: cells and membranes/)
  assert.match(blank.problem, /empty/)
  assert.match(word.text, /Café/)
  assert.match(word.text, /<td><p>Wk<\/p>\s*<\/td><td><p>Topic/)
  assert.match(broken.problem, /could not be read/)
  assert.equal(old.text, "café")
  assert.match(empty.problem, /empty/)
  assert.match(other.problem, /Export it as a PDF first/)
  assert.match((await sourceText(join(dir, "gone.txt"))).problem, /no longer/)
  assert.equal(canRead("Syllabus.PDF"), true)
})

const photo = (w = 600, h = 400) =>
  sharp({ create: { width: w, height: h, channels: 3, background: "#ccd" } })

test("pages with no text are found, and drawn without what a phone adds", async () => {
  const dir = await tempDir()
  const file = (name) => join(dir, name)
  // Handwriting from a tablet: no text, no image, many strokes.
  const strokes = Array.from({ length: 30 }, (_, i) => `${i} 10 m ${i} 90 l S`).join("\n")
  await writeFile(file("ink.pdf"), pdf(strokes))
  await writeFile(
    file("photo.jpg"),
    await photo()
      .jpeg()
      .withExif({ IFD0: { Make: "PhoneMaker" } })
      .toBuffer(),
  )

  assert.deepEqual(await sourceText(file("ink.pdf")), { pages: [""], pictures: [1] })
  assert.deepEqual(await sourceText(file("photo.jpg")), { pages: [""], pictures: [1] })
  assert.match((await readFile(file("photo.jpg"))).toString("latin1"), /PhoneMaker/)
  const [drawn] = await pagePictures(file("photo.jpg"), [1])
  const bytes = Buffer.from(drawn, "base64")
  assert.doesNotMatch(bytes.toString("latin1"), /PhoneMaker/)
  assert.equal((await sharp(bytes).metadata()).width, 600)
  const [page] = await pagePictures(file("ink.pdf"), [1])
  assert.equal((await sharp(Buffer.from(page, "base64")).metadata()).height, 2000)
  await assert.rejects(pagePictures(file("ink.pdf"), [9]), /could not be read/)
})

test("slides give their words in show order, with tables and speaker notes", async () => {
  const dir = await tempDir()
  const p = (t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`
  const sld = (inner, attr = "") =>
    `<p:sld ${attr}><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:sld>`
  const cell = (t) => `<a:tc><a:txBody>${p(t)}</a:txBody></a:tc>`
  const rels = (...targets) =>
    `<Relationships>${targets.map((t, i) => `<Relationship Id="r${i + 1}" Type="x" Target="${t}"/>`).join("")}</Relationships>`
  const deck = async (parts) => {
    const zip = new JSZip()
    for (const [name, xml] of Object.entries(parts)) zip.file(name, xml)
    const file = join(dir, `${Object.keys(parts).length}.pptx`)
    await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }))
    return sourceText(file)
  }
  const got = await deck({
    "ppt/presentation.xml":
      '<p:sldIdLst><p:sldId id="1" r:id="r2"/><p:sldId id="2" r:id="r1"/><p:sldId id="3" r:id="r3"/></p:sldIdLst>',
    "ppt/_rels/presentation.xml.rels": rels(
      "slides/slide1.xml",
      "slides/slide2.xml",
      "slides/slide3.xml",
    ),
    "ppt/slides/slide1.xml": sld(
      `<a:tbl><a:tr>${cell("Week")}${cell("Topic")}</a:tr></a:tbl>`,
      'show="0"',
    ),
    "ppt/slides/slide2.xml": sld(
      `${p("Cells &amp; &lt;walls&gt;")}<a:p><a:fld type="slidenum"><a:t>7</a:t></a:fld></a:p>`,
    ),
    "ppt/slides/slide3.xml": sld("<p:pic/>"),
    "ppt/slides/_rels/slide2.xml.rels": rels("../notesSlides/notesSlide1.xml"),
    "ppt/notesSlides/notesSlide1.xml": `<p:sp><p:ph type="sldNum"/>${p("7")}</p:sp><p:sp><p:ph type="body" idx="1"/>${p("Ask first.")}</p:sp>`,
  })
  assert.equal(
    got.text,
    "[slide 1]\nCells & <walls>\nSpeaker notes: Ask first.\n\n[slide 2, hidden]\nWeek | Topic\n\n" +
      "[slide 3]\n(This slide is mostly a picture, which is not included.)",
  )
  assert.match(got.remark, /Speaker notes are included\. 1 slide is a picture/)
  const pictures = await deck({
    "ppt/presentation.xml": '<p:sldId id="1" r:id="r1"/>',
    "ppt/_rels/presentation.xml.rels": rels("slides/slide1.xml"),
    "ppt/slides/slide1.xml": sld("<p:pic/>"),
  })
  assert.match(pictures.problem, /Save it as a PDF/)
})

test("a file that cannot be read says what to do instead", () => {
  assert.equal(cannotRead("a.PPTX"), null)
  assert.match(cannotRead("a.heic"), /JPEG/)
  assert.match(cannotRead("a.xlsx"), /CSV/)
  assert.match(cannotRead("a.mp4"), /cannot be read/)
})
