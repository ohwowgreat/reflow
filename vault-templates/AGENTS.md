# Agent instructions — course wiki at {{SCHOOL}}

This folder is an AI-maintained course wiki. **Read `CLAUDE.md` in this folder first, completely, before doing anything.** It is the schema: folder structure, workflows (ingest / query / lint / reflow), naming conventions, and guardrails.

The non-negotiables, restated:

- `raw/` is immutable. Read only.
- Read `wiki/index.md` before any query; update it on every ingest; append one entry to `wiki/log.md` per operation.
- **Never set `publish: public` on any page.** Publishing to the student site is the teacher's decision, page by page. You may propose candidates in your report.
- `## Teacher notes` is always a page's last section; never place student-facing content below it.
- **No student PII anywhere in this vault** — no names, rosters, individual grades, contacts, photos.
- Never invent a date. Dates trace to `wiki/shared/academic-calendar.md` or a raw source, or are written `TBC`.
- Never delete pages, move assessments, or move calendar anchors without explicit confirmation.
