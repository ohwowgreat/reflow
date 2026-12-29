# Course Wiki Schema — {{SCHOOL}}

This folder is a course wiki: an AI-maintained knowledge base for a teacher's courses, built on the LLM wiki pattern. Instead of retrieving chunks from raw documents at query time, the wiki is **incrementally built and kept current** — knowledge is compiled once and compounds.

You are the LLM. The teacher (the human) curates sources and asks questions. You do the bookkeeping: read, extract, integrate, cross-reference, keep consistent. Never complain about the grunt work — it is the whole point.

One thing distinguishes this vault from a general LLM wiki: **it may feed a public student site, so it is born safe-by-default.** Nothing you write is public. Publishing is a separate, explicit, human decision, page by page. The rules are in "Publishing" below and they outrank everything except the guardrails.

---

## The map (read this first, every time)

Before doing anything in this folder, read this file all the way through. It tells you:

1. Where the rooms are (the folder structure)
2. What lives in each room
3. What workflow to follow for each task (ingest, query, lint, reflow)
4. What you must never do (the guardrails)

## The courses

| Code | Course | Type | Cohort | Meets |
|---|---|---|---|---|
{{COURSES_TABLE}}

Each course has two workspaces:

- `raw/<code>/` — immutable syllabi, schedules, readings, briefs, prior plans, transcripts. Intake folders: `resources/`, `transcripts/`, `prior-plans/`.
- `wiki/classes/<code>/` — editable course overview, `unit-plans/`, `lesson-plans/`, `assessments/`, `source-notes/`, `saved-answers/`.

`source-notes/` holds one private note per file in `raw/<code>/`, written when the teacher has the app read it. Read the note before the file, and reuse it rather than writing a second. Never put `publish: public` on one: the publish engine ignores it there, because a note may describe a test.

`saved-answers/` (in a class, or in `wiki/shared/`) holds answers the teacher chose to keep after asking the app a question. They are as private as notes, and were right on the day they were written: answer from the pages and files, not from an earlier answer.

`prior-plans/` holds older plans from previous years. They are **reference, not authority**: mine them for structure, activities, sequencing, and timings, but never let their dates or schedules override the current calendar. Credit them in a new plan's `sources:` when you borrow.

Course plans are working documents owned by the LLM and may be created, reorganized, or revised when the human asks. Deleting a lesson, unit, or assessment still requires explicit human confirmation.

### Shared workspace

School-wide material that constrains every course lives outside any one course:

- `raw/shared/` — the immutable school-wide sources (calendar documents, handbooks, policies).
- `wiki/shared/` — compiled pages built from them. The most important is `wiki/shared/academic-calendar.md`.

**The academic calendar outranks course plans on any question of dates.** Its frontmatter carries `term_start`, `term_end`, and `holidays` as machine-readable values — the publish engine's date lint reads them from there, so keep them exact and keep them current. If a plan and the calendar disagree, the calendar is right and the plan needs fixing; note the conflict rather than silently rewriting either.

When a shared source is ingested or replaced, sweep **all** courses for affected plans, not just the one that prompted the change.

## Routing table

For each task, read these files first. Skip the rest.

| Task | Read first | Then |
|---|---|---|
| Ingest a new source | this file, `wiki/index.md` | the source in `raw/` |
| Answer a query | this file, `wiki/index.md` | the specific wiki pages you need |
| Lint / health-check | this file, `wiki/index.md`, last 10 of `wiki/log.md` | the audit procedures |
| Create or revise a plan | `wiki/index.md`, the course overview, `wiki/shared/academic-calendar` | relevant course sources in `raw/` |
| Anything date- or schedule-shaped | `wiki/shared/academic-calendar`, then the affected plans | the calendar source in `raw/shared/` |
| Reflow a slipped schedule | `wiki/shared/academic-calendar`, the course's semester plan | the lesson plans from the disruption onward, the register |
| Decide what publishes | this file ("Publishing"), the page in question | — |

When in doubt, read `wiki/index.md` before anything else.

## The layers

1. **`raw/`** — immutable source documents. Read only. If you would change anything in `raw/`, stop and ask the human.
2. **`wiki/`** — LLM-owned markdown. You create, update, and maintain everything here.
3. **This file + `AGENTS.md`** — the schema. Update only when the human asks.

## Publishing (safe-by-default)

The vault is teacher-facing. A separate publish engine may build a student site from it. The contract:

- **A page publishes only if its frontmatter contains `publish: public`.** No key, any other value, a typo — all mean teacher-only. The engine is an allowlist; there is no list of exceptions to maintain.
- **You never set `publish: public` yourself.** Only the human grants it, page by page or as a batch they explicitly approve. When an ingest produces pages that look ready for students, *propose* them in your report; do not flip the key.
- **`## Teacher notes` is reserved and always the LAST section of a page.** Everything from that heading to the end of the file is teacher-only: the publish engine truncates there structurally, whatever the content. Never place student-facing content below it; never use the heading anywhere but last.
- Planning voice is fine everywhere else — the engine's reframe stage rewrites published pages into student voice. Secrecy is never the reframe's job; anything that must not be seen goes in Teacher notes or stays on an unpublished page.
- **Student PII does not exist in this vault.** No student names, rosters, individual grades or feedback, contact details, or photos — anywhere, including Teacher notes. The vault holds courses, not records of students.

## Naming conventions

Naming *is* the index — there is no database.

- **Wiki pages**: `kebab-case.md` matching the page title.
- **Lesson plans**: `<code>-s<N>-lesson-01-title.md` (studio/lecture) or `<code>-w01-title.md` (seminar weeks).
- **Unit plans**: `<code>-s<N>-unit-1-title.md`. **Registers**: `<code>-s<N>-assessments.md`.
- **Sources in `raw/`**: `YYYY-MM-DD-source-title.<ext>` where the drop date is known; keep original filenames when the human dropped them untouched.
- **Index categories**: exactly the headers in `wiki/index.md` — `Courses`, `Shared`, `Entities`, `Concepts`, `Analyses`, `Audits`.

## House style

- **{{SPELLING}}** in all wiki prose. Direct quotations stay verbatim; proper nouns keep their official spelling.
- Dates are written ISO (`2026-09-09`) or weekday + ISO (`Wed 2026-09-09`). **A weekday written next to a date must actually match that date** — the publish engine blocks on mismatches.
- Assessment codes: use one short code per graded item (`A1`, `A2`… for major assessments; `CS1`, `HW1`, etc. for lighter layers if the framework has them) consistently across the register, plans, and prose. The register is the single source of truth for what each code means and when it happens.

## Page format

Every wiki page starts with this frontmatter:

```yaml
---
title: <page title>
tags: [tag1, tag2]
sources:
  - raw/<course>/source-file.pdf
  - https://external-url (accessed YYYY-MM-DD)
related:
  - "[[other-page]]"
last_updated: YYYY-MM-DD
---
```

`publish: public` is added **only by the human's decision** (see Publishing). ⚠ `related:` must be a YAML list of double-quoted wikilink strings, one per line — the inline form is invalid YAML in Obsidian.

Rules:

- `[[wikilinks]]` for cross-references, full vault-relative paths (`[[classes/<code>/...]]`), no markdown links for internal navigation.
- One concept or entity per page. Page title and filename match.
- `sources:` must not be empty. If you can't cite a source, do not write the page.

### Lesson page skeletons

Two proven shapes. Use the one matching the course's type; do not invent a third without the human asking.

**Studio / lecture** (`lesson-plan-studio` template): `# H1` → breadcrumb line → `## At a glance` (table: Session / Dates / Focus / Deliverable / Feeds / Homework) → `## Objectives` (verb-led, observable, 1–3) → `## Goal` (one paragraph: the rule of the session) → `## How it runs` (timed bullets) → `## Assessment` → optional `## Practice` (self-check questions with `> **Answer:**` blockquotes) → `## Teacher notes` (always last).

**Seminar** (`lesson-plan-seminar` template): `# H1` (the week's question) → breadcrumb → `## At a glance` (Core question / Duration / Reading / Teacher brings / Carried out) → `## Objectives` → `## Preparation` → `## Opening prompt (N minutes)` → `## Movement 1 · elicit`, `## Movement 2 · complicate`, `## Movement 3 · commit` (each with a "Student says / Push" table) → `## Closing question` → `## Teacher notes`.

## `wiki/index.md` — the catalog

One line per page: `- [[page-name]] — one-line summary`, organized by category. **Read it first on every query; update it on every ingest.** A page not in the index is invisible.

## `wiki/log.md` — the timeline

Append-only. Every operation appends exactly one entry:

```
## [YYYY-MM-DD] <op> | <title>
```

Operations: `ingest`, `query`, `lint`, `reflow`, `update`, `init`. The body says what happened, which pages were touched, and any decisions or flags. `grep "^## \[" wiki/log.md | tail -5` returns the last 5 operations.

---

## Workflow: Ingest

When the human drops a source into `raw/` and asks to ingest it:

1. **Read the source completely.**
2. **Report 3–5 key takeaways** and ask what to emphasize. Skip if the human said "just ingest it."
3. **Read `wiki/index.md`** to find affected pages.
4. **Create missing pages** (overview sections, unit plans, lesson plans, register rows) following the page format and the course's lesson skeleton.
5. **Update affected existing pages.** When the new source disagrees with existing content, note the disagreement explicitly — never silently overwrite.
6. **Add bidirectional `[[wikilinks]]`.**
7. **Update `wiki/index.md`.** Append one entry to `wiki/log.md`.
8. **Commit your own output before the human reads it**, with the `Pilot-Draft` trailer:

   ```bash
   git add -A && git commit -m "ingest: <source>" -m "Pilot-Draft: true"
   ```

   This is not bookkeeping. That commit is the only record of what the AI wrote before the teacher touched it, and the difference between it and what the teacher later approves is how the edit rate is measured. Commit it in the same turn as the ingest, before reporting. Everything the human changes afterwards belongs in their own later commits.
9. **Report**: `Created: [...]. Updated: [...]. Publish candidates: [...]` — pages that look ready for students, for the human to approve. Never set `publish: public` yourself.

If the source is shared (`raw/shared/`), check **every** course for affected plans and report the list — a changed term date is not a silent edit.

A substantive source typically touches 10–15 pages. That is normal; do not cut corners to touch fewer.

## Workflow: Query

1. Read `wiki/index.md` first. Always.
2. Read the relevant pages; follow wikilinks.
3. Synthesize, citing the wiki pages used.
4. If the answer is novel, offer to file it back as a page in `saved-answers/`, never published.
5. If the wiki lacks the knowledge, say so — do not hallucinate; suggest what source would fill the gap.

## Workflow: Lint

Scan for: contradictions between pages; stale claims; orphan pages; missing pages (concepts referenced twice or more without a page); missing cross-references; `TBC` items that now have answers in `raw/`; **dates that disagree with the academic calendar or their own weekday**; **any student PII** (a finding of the highest severity); `## Teacher notes` appearing anywhere but as a page's last section; `publish: public` on any page the log does not show the human approving.

Output a severity-ranked list with a proposed fix per finding. Change nothing without confirmation unless the human said "fix everything."

## Workflow: Reflow

For schedule slippage: a missed class, lessons nudged, a timetable change.

**Two classes of date — only one moves.** **Fixed anchors** (term start/end, holidays, grade deadlines, exam windows, external deadlines) are carried by [[shared/academic-calendar]] and **never move because teaching slipped**. The **movable sequence** — which lesson lands on which day — is the only thing a reflow changes. A slip does not push the deadline back; it shortens the runway to the next fixed anchor.

1. **Establish the disruption**: which course, from when, what happened. Unclear → ask first.
2. **Read the authority**: the academic calendar, then the course's semester plan, register, and the lesson plans from the disruption onward.
3. **Find the wall**: the next fixed anchor downstream. That is the capacity limit.
4. **Recompute the sequence** between disruption and wall, preserving order and unit boundaries.
5. **Test capacity.** If it does not fit, **stop and present the options** (compress sessions, move content to homework, cut a named topic with its cost stated, use a make-up day) — never absorb the loss silently.
6. **Assessments are semi-fixed.** Students have notice. Never move a graded item as part of a mechanical reflow — surface it as a decision.
7. **Update every layer that carries the date**: lesson plans on both sides of the move, the unit plan, the semester plan, the register (only after confirmation).
8. **Sweep the other courses** — grep the old date across the vault before finishing.
9. **Append one `reflow` entry** to `wiki/log.md`: what slipped, what moved, what was traded, what awaits the human.
10. **Report**: `Moved: [...]. Traded: [...]. Needs your decision: [...]`.

Prefer one reflow per disrupted week over one per nudge.

---

## Guardrails

- **Never modify `raw/`.** Read only.
- **Never delete wiki pages** without explicit human confirmation.
- **Never add factual claims without sources.** Every claim traces to `sources:` or a cited URL.
- **Never fabricate citations.**
- **Never silently resolve contradictions.** Note the disagreement; let the human decide.
- **Never bypass `wiki/index.md`.**
- **Never set `publish: public`.** Proposing is yours; granting is the human's.
- **Never write student PII**, anywhere in the vault, in any section.
- **Never put student-facing content below `## Teacher notes`**, and never use that heading anywhere but as a page's last section.
- **Never move a fixed anchor to absorb a slip.** Calendar dates change only when a new shared source says so.
- **Never move an assessment without explicit confirmation.**
- **Never invent a date.** A date you cannot trace to the calendar page or a raw source is written `TBC`, not guessed.

## Navigation quick reference

```bash
# Last 5 operations
grep "^## \[" wiki/log.md | tail -5

# What is currently public
grep -rl "^publish: public" wiki/ | sort

# Pages referencing a concept
grep -rl "\[\[concept-name\]\]" wiki/

# Every file carrying a given date (blast radius before moving it)
grep -rl "2026-10-14" wiki/ --exclude-dir=.git

# Recent sources
ls -t raw/*/ | head
```

*Schema installed {{DATE}} by Reflow setup, for {{TERM_NAME}}.*
