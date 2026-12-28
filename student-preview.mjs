// student-preview.mjs — a page as formatted text, for the app's Student view.
//
// This is a reading view, not the site: no theme, no diagrams, no typeset maths.
// What it must get right is the words. Anything it cannot format is therefore
// shown as it was typed, never left out, because the one thing a preview may
// not do is hide text that students will see.
//
// The result goes into the app's own page, which can publish and push. So it is
// built from a syntax tree with raw HTML turned off, links keep only web and
// mail addresses, and pictures become their description rather than a request
// to wherever they are hosted.

import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import remarkRehype from "remark-rehype"
import { toHtml } from "hast-util-to-html"
import { findAndReplace } from "mdast-util-find-and-replace"

const text = (value) => ({ type: "text", value })
const styled = (tag, className, children) => ({
  type: "emphasis",
  data: { hName: tag, hProperties: { className: [className] } },
  children,
})

// HTML the engine writes itself, in a form worth reading.
function engineHtml(value) {
  if (/^<details class="reveal"><summary>Show answer<\/summary>$/.test(value.trim()))
    return styled("span", "pv-tag", [text("Hidden until tapped")])
  if (value.trim() === "</details>") return null
  const plate = value.match(/^<figure class="plate[^>]*>\s*<img [^>]*alt="([^"]*)"/)
  if (plate) return styled("span", "pv-tag", [text(`Picture: ${plate[1] || "no description"}`)])
}

function tidy(node) {
  if (!node.children) return
  node.children = node.children.flatMap((child) => {
    if (child.type === "html") {
      const known = engineHtml(child.value)
      if (known === null) return []
      return [
        known ?? { type: node.type === "paragraph" ? "inlineCode" : "code", value: child.value },
      ]
    }
    if (child.type === "image" || child.type === "imageReference")
      return [styled("span", "pv-tag", [text(`Picture: ${child.alt || "no description"}`)])]
    tidy(child)
    if (
      (child.type === "link" && !/^(?:https?:|mailto:)/i.test(child.url)) ||
      child.type === "linkReference"
    )
      return [styled("span", "pv-link", child.children)]
    return [child]
  })
}

function wikiLinks(tree) {
  findAndReplace(tree, [
    [
      /(!?)\[\[([^\]|]*?)(?:\\?\|([^\]]*))?\]\]/g,
      (_, embed, target, label) =>
        styled("span", embed ? "pv-tag" : "pv-link", [
          text((embed ? "Embedded: " : "") + (label || target.split("/").pop())),
        ]),
    ],
    // A callout's type sets its colour on the site; here it is just its label.
    [/^\[!([\w-]+)\][+-]?[ \t]*/, (_, type) => styled("span", "pv-tag", [text(type)])],
  ])
}

const parser = unified().use(remarkParse).use(remarkGfm)
const toHast = unified().use(remarkRehype)

export function previewHtml(markdown) {
  const tree = parser.parse(markdown.replace(/^---\n[\s\S]*?\n---\n/, ""))
  tidy(tree)
  wikiLinks(tree)
  const hast = toHast.runSync(tree)
  const visit = (node) => {
    if (node.tagName === "a" && /^(?:https?:|mailto:)/i.test(node.properties.href ?? ""))
      Object.assign(node.properties, { target: "_blank", rel: ["noopener", "noreferrer"] })
    node.children?.forEach(visit)
  }
  visit(hast)
  return toHtml(hast)
}
