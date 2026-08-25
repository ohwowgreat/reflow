---
title: Academic Calendar
tags: [shared, calendar]
sources:
  - onboarding interview, {{DATE}}
related:
  - "[[index]]"
last_updated: {{DATE}}
term_start: {{TERM_START}}
term_end: {{TERM_END}}
holidays:
{{HOLIDAY_LINES}}
---

# Academic Calendar

Term dates, holidays, and the bell schedule for {{SCHOOL}}, {{TERM_NAME}}.

## Term

| | |
|---|---|
| Term | {{TERM_NAME}} |
| First day | {{TERM_START}} |
| Last day | {{TERM_END}} |

## Holidays and no-class days

{{HOLIDAY_TABLE}}

## Bell schedule

{{BELL_SCHEDULE}}

## Assessment rules

{{ASSESSMENT_RULES}}

## Teacher notes

- **This page is the authority on every date in the vault.** A course plan that disagrees with it is wrong and needs fixing; the page itself changes only when a new shared source says so.
- The frontmatter's `term_start`, `term_end`, and `holidays` are **machine-read by the publish engine's date lint**: a published date outside the term window, on a holiday, or contradicting its own weekday blocks the site build. Keep them exact, and write holiday ranges as `YYYY-MM-DD..YYYY-MM-DD`.
- Replace the interview-sourced facts above with an ingested official calendar document as soon as one lands in `raw/shared/`, and re-verify every plan date against it when that happens.
