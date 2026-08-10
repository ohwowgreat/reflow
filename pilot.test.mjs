// Tests for the pilot metrics.
//
// Two of the pilot's gates are answered by this code, and both are the kind of
// measurement that fails quietly: a mis-parsed transcript reads as "cheap", a
// mis-counted diff reads as "the teacher barely edited anything". Neither
// failure announces itself in December, which is why they are tested now.

import { test } from "node:test"
import assert from "node:assert/strict"
import { cost, normalize, changedLines } from "./pilot.mjs"

// ── Pricing ─────────────────────────────────────────────────────────────────

test("cost: prices input, output, and both cache tiers", () => {
  // 1M input at $5 = $5.00; 1M output at $25 = $25.00.
  assert.equal(
    cost("claude-opus-5", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }),
    5,
  )
  assert.equal(
    cost("claude-opus-5", { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }),
    25,
  )
  // Cache reads bill at 0.1x input, writes at 1.25x.
  assert.equal(
    cost("claude-opus-5", { input: 0, output: 0, cacheRead: 1_000_000, cacheWrite: 0 }),
    0.5,
  )
  assert.equal(
    cost("claude-opus-5", { input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000 }),
    6.25,
  )
})

test("cost: cache reads are the cheap path, and that must not invert", () => {
  // The whole economic argument for the reframe cache is that a re-read costs
  // a fraction of a fresh read. If this ever flips, the steady-state cost
  // projection in the plan is wrong.
  const fresh = cost("claude-opus-5", { input: 500_000, output: 0, cacheRead: 0, cacheWrite: 0 })
  const cached = cost("claude-opus-5", { input: 0, output: 0, cacheRead: 500_000, cacheWrite: 0 })
  assert.ok(cached < fresh / 5, `cached ${cached} should be far below fresh ${fresh}`)
})

test("cost: unknown models return null rather than a wrong number", () => {
  // Silently pricing an unknown model at zero would understate the gate.
  assert.equal(
    cost("some-future-model", { input: 1e6, output: 1e6, cacheRead: 0, cacheWrite: 0 }),
    null,
  )
  assert.equal(cost(undefined, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }), null)
})

test("cost: dated model snapshots resolve to their base price", () => {
  assert.equal(
    cost("claude-haiku-4-5-20251001", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }),
    1,
  )
})

test("cost: model tiers are priced distinctly", () => {
  const m = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }
  assert.ok(cost("claude-haiku-4-5", m) < cost("claude-sonnet-5", m))
  assert.ok(cost("claude-sonnet-5", m) < cost("claude-opus-5", m))
  assert.ok(cost("claude-opus-5", m) < cost("claude-fable-5", m))
})

// ── Edit detection ──────────────────────────────────────────────────────────

const page = (fm, body) => `---\n${fm}\n---\n${body}`

test("normalize: the publish key is approval, not an edit", () => {
  // This is the single most important exclusion in the whole metric. Granting
  // `publish: public` IS the teacher's approval step; counting it as an edit
  // would make every approved page read as edited and fail the gate outright.
  const before = page("title: X\nlast_updated: 2026-08-09", "# X\n\nBody text.\n")
  const after = page("publish: public\ntitle: X\nlast_updated: 2026-08-10", "# X\n\nBody text.\n")
  assert.equal(changedLines(normalize(before), normalize(after)), 0)
})

test("normalize: whitespace and blank-line churn is not an edit", () => {
  const before = page("title: X", "# X\n\nBody text.\n")
  const after = page("title: X", "# X\n\n\nBody text.   \n\n")
  assert.equal(changedLines(normalize(before), normalize(after)), 0)
})

test("changedLines: counts real content changes in both directions", () => {
  const before = page("title: X", "# X\n\nOne.\nTwo.\nThree.\n")
  // One line rewritten (1 removed + 1 added), one added.
  const after = page("title: X", "# X\n\nOne.\nTwo, rewritten.\nThree.\nFour.\n")
  assert.equal(changedLines(normalize(before), normalize(after)), 3)
})

test("changedLines: a deletion counts", () => {
  const before = page("title: X", "# X\n\nOne.\nTwo.\n")
  const after = page("title: X", "# X\n\nOne.\n")
  assert.equal(changedLines(normalize(before), normalize(after)), 1)
})

test("changedLines: a substantive rewrite scores well above the material threshold", () => {
  // The gate treats >2 changed lines as material. A real rewrite must clear it
  // comfortably, or genuine edits get scored as proofreading.
  const before = page(
    "title: X",
    "# X\n\n## Goal\n\nThe old goal paragraph.\n\n## Runs\n\n- One step.\n",
  )
  const after = page(
    "publish: public\ntitle: X",
    "# X\n\n## Goal\n\nA completely different goal, restated.\n\n## Runs\n\n- First step, split.\n- Second step, added.\n",
  )
  assert.ok(changedLines(normalize(before), normalize(after)) > 2)
})

test("normalize: frontmatter content changes still count", () => {
  // Only the workflow keys are exempt — a changed title is a real edit.
  const before = page("title: Old Title\npublish: public", "# X\n\nBody.\n")
  const after = page("title: New Title\npublish: public", "# X\n\nBody.\n")
  assert.equal(changedLines(normalize(before), normalize(after)), 2)
})
