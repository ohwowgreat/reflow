// student-page.mjs — one vault page on its way to being a student page.
//
// The build and the app's preview both need this, and they have to agree
// exactly: the preview is only worth reading if it is what the build will do,
// and the build only reuses a previewed rewrite if it hashes the same text.

import {
  aliasBareLinks,
  derefDropped,
  heroFigure,
  practiceDetails,
  splitPractice,
  stripTeacherNotes,
} from "./filter.mjs"

export const titleOf = (fm) => fm.match(/^title:\s*"?(.+?)"?\s*$/m)?.[1]

// Before the model: Teacher notes cut, links to private pages turned into
// plain text, and a lesson's Practice section set aside.
export function beforeRewrite({ rel, body: raw, publishedTargets, redirects }) {
  const notes = stripTeacherNotes(raw)
  let body = derefDropped(notes.body, publishedTargets, redirects)
  body = body.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n"
  // After every deterministic clean, so the practice text got the same
  // treatment (links dereferenced) as the rest of the page.
  let practice = ""
  if (rel.includes("lesson-plans/")) ({ body, practice } = splitPractice(body))
  return { body, practice, notes }
}

// After the model: links read as titles, Practice goes back on the end.
export function afterRewrite(page, titles) {
  let body = aliasBareLinks(page.body, titles)
  if (page.practice)
    body = body.trimEnd() + "\n\n" + practiceDetails(aliasBareLinks(page.practice, titles))
  // The rewrite keeps the H1 verbatim; the hero goes above it.
  if (page.hero) {
    const depth = page.rel.split("/").length - 1
    body = heroFigure(page.hero, page.heroAlt ?? page.title ?? "", page.heroCaption, depth) + body
  }
  return body
}
