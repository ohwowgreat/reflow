// The app shows page text as formatted HTML, on the same address that can edit
// the vault. Pages take in text from anywhere, so none of it may run.

import { test } from "node:test"
import assert from "node:assert/strict"
import { previewHtml } from "./student-preview.mjs"

test("nothing on a page can run in the app", async () => {
  for (const hostile of [
    "<img src=x onerror=alert(1)>",
    "Hi <script>alert(1)</script> there",
    "<iframe src=https://elsewhere.test></iframe>",
    "[click](javascript:alert(1))",
    "[click](JaVaScRiPt:alert(1))",
    "[click](data:text/html,<script>alert(1)</script>)",
    '[[a|"><img src=x onerror=alert(1)>]]',
  ]) {
    const html = await previewHtml(hostile)
    // Tags of the page's own come out as visible text, so none is a real one.
    assert.doesNotMatch(html, /<(?:img|script|iframe|svg|object)\b/i, hostile)
    assert.doesNotMatch(html, /href="(?!https?:|mailto:)/i, hostile)
  }
})

test("looking at a page fetches nothing", async () => {
  const html = await previewHtml("![A cell](https://elsewhere.test/a.png)")
  assert.match(html, /Picture: A cell/)
  assert.doesNotMatch(html, /elsewhere\.test/)
})

test("ordinary pages read as they should", async () => {
  const html = await previewHtml(
    "# Cells\n\n**Draw** one. See [[classes/bio/bio|the overview]] or [this](https://ok.test).\n\n| a | b |\n|---|---|\n| 1 | 2 |\n",
  )
  assert.match(html, /<h1>Cells<\/h1>/)
  assert.match(html, /<strong>Draw<\/strong>/)
  assert.match(html, /class="pv-link">the overview</)
  assert.match(html, /<a href="https:\/\/ok\.test"[^>]*rel="noopener noreferrer"/)
  assert.match(html, /<td>2<\/td>/)
})
