// A whole site, from vault to finished pages: the part no unit test can vouch
// for. It reads what was built the way a student's browser would find it.

import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { makeSite, run } from "./test-support.mjs"

const LESSON = "classes/bio/lesson-plans/bio-w01.md"
let s, pub, files

before(async () => {
  s = await makeSite({
    files: [
      "quartz",
      "quartz.config.ts",
      "quartz.layout.ts",
      "tsconfig.json",
      "globals.d.ts",
      "index.d.ts",
    ],
  })
  await s.page(
    LESSON,
    "# Cells\n\nYou will draw a cell. Energy is $E = mc^2$.\n\n" +
      "```mermaid\ngraph LR\n  A --> B\n```\n\n" +
      "Next is [[classes/bio/lesson-plans/bio-w02|the secret one]].\n\n" +
      "## Practice\n\n1. What holds DNA?\n\n> **Answer:** The nucleus.\n\n" +
      "## Teacher notes\n\nMarmalade.\n",
  )
  await s.page("classes/bio/lesson-plans/bio-w02.md", "# Next\n\nTangerine.\n", { live: false })
  const sync = await run(s.site, "sync.mjs", { REFRAME: "off" })
  assert.equal(sync.code, 0, sync.out)
  const build = await run(s.site, "quartz/bootstrap-cli.mjs", {}, ["build"])
  assert.equal(build.code, 0, build.out)
  pub = join(s.site, "public")
  files = (await readdir(pub, { recursive: true })).map((f) => f.replaceAll("\\", "/"))
})
after(() => s && rm(s.root, { recursive: true, force: true, maxRetries: 10 }))

// Not Mermaid itself (its error messages link to its own help pages), nor the
// themes for a comments widget that no page here loads.
const textFiles = async () =>
  Promise.all(
    files
      .filter(
        (f) => /\.(html|xml|json|css|js)$/.test(f) && !/^static\/(?:mermaid|giscus)\//.test(f),
      )
      .map(async (f) => [f, await readFile(join(pub, f), "utf8")]),
  )

test("the public page is there, and nothing private is anywhere in the site", async () => {
  const html = await readFile(join(pub, LESSON.replace(/md$/, "html")), "utf8")
  assert.match(html, /You will draw a cell/)
  assert.match(html, /<details class="reveal">/)
  assert.match(html, /the secret one/)
  assert.ok(!files.some((f) => f.includes("bio-w02")))
  // Search index, feed and link previews included, not just the pages.
  for (const [f, text] of await textFiles()) assert.doesNotMatch(text, /Marmalade|Tangerine/, f)
})

test("opening a page contacts nobody but the site", async () => {
  for (const [f, text] of await textFiles()) {
    if (f.endsWith(".html"))
      for (const [tag] of text.matchAll(/<(?:link|script|img|iframe|source)\b[^>]*>/g)) {
        const url = tag.match(/\s(?:src|href)="((?:https?:)?\/\/[^"]*)"/)?.[1]
        // An address of the site's own is still the site.
        assert.ok(!url || /^https:\/\/example\.test\//.test(url), `${f}: ${tag}`)
      }
    if (f.endsWith(".css")) assert.doesNotMatch(text, /url\(["']?(?:https?:)?\/\/|@import/, f)
    assert.doesNotMatch(text, /jsdelivr|cdnjs|unpkg|fonts\.g(?:oogleapis|static)/, f)
  }
})

test("every font and script the stylesheet asks for is in the site", async () => {
  const css = await readFile(join(pub, "index.css"), "utf8")
  const wanted = [...css.matchAll(/url\(["']?(static\/[^)"']+)/g)].map((m) => m[1])
  assert.ok(wanted.length > 10, "the fonts are missing from the stylesheet")
  for (const name of ["Fraunces", "Inter", "IBM Plex Mono", "KaTeX_Main"])
    assert.match(css, new RegExp(`font-family:\\s*"?${name}`), name)
  for (const f of [...new Set(wanted), "static/mermaid/mermaid.min.js"])
    assert.ok(existsSync(join(pub, f)), f)
})
