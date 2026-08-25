---
title: Log
---

# Log

Append-only operation history. Format: `## [YYYY-MM-DD] <op> | <title>` where `<op>` is one of `ingest`, `query`, `lint`, `reflow`, `update`, `init`.

## [{{DATE}}] init | Course wiki initialized

Vault created by course-wiki-setup for {{SCHOOL}}, {{TERM_NAME}}. Courses: {{COURSE_LIST}}. Wrote the schema (CLAUDE.md, AGENTS.md), [[shared/academic-calendar]] from the onboarding interview, one overview and one assessment register skeleton per course, and this scaffolding. Publishing is safe-by-default: no page carries `publish: public` yet.
