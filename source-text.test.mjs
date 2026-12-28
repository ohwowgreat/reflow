import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import JSZip from "jszip"
import { canRead, sourceText } from "./source-text.mjs"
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
    read("scan.pdf", pdf("0 0 100 100 re f")),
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
  assert.match(blank.problem, /scan/)
  assert.match(word.text, /Café/)
  assert.match(word.text, /<td><p>Wk<\/p>\s*<\/td><td><p>Topic/)
  assert.match(broken.problem, /could not be read/)
  assert.equal(old.text, "café")
  assert.match(empty.problem, /empty/)
  assert.match(other.problem, /Only PDF/)
  assert.match((await sourceText(join(dir, "gone.txt"))).problem, /no longer/)
  assert.equal(canRead("Syllabus.PDF"), true)
})
