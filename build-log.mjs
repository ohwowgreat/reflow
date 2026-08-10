// build-log.mjs — the contract between a build and the sentence a teacher reads.
//
// The app streams sync.mjs output straight to the browser, so the only way the
// UI knows whether anything reached students is by reading the log. That makes
// this parse load-bearing: get it wrong in one direction and a teacher pushes a
// site that never built; get it wrong in the other and they re-run a build that
// already worked.
//
// Writer and reader live here together on purpose. When the marker was written
// in one file and matched in another, they drifted (a stray byte in the
// separator), and the UI reported a clean 9-page publish as a failed build.

export const EXIT_MARKER = (code) => `EXIT:${code}`

const EXIT_RE = /^EXIT:(-?\d+)$/m
const PUBLISHED_RE = /^Published (\d+) of (\d+) pages/m

export function readBuildLog(log) {
  const text = String(log ?? "")
  const m = text.match(EXIT_RE)
  const published = text.match(PUBLISHED_RE)
  return {
    // No marker means the stream was cut off. That is not a success, and it is
    // not a clean failure either — treat it as failed, which is the safe read.
    code: m ? Number(m[1]) : null,
    warned: text.includes("⚠"),
    published: published ? Number(published[1]) : null,
    total: published ? Number(published[2]) : null,
  }
}

// Three outcomes, because "it worked" and "it worked but read the warnings" are
// different things to a teacher about to give students the address.
export function verdictOf(log) {
  const r = readBuildLog(log)
  if (r.code !== 0) return { ...r, status: "failed" }
  if (r.warned) return { ...r, status: "warned" }
  return { ...r, status: "ok" }
}
