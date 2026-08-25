---
title: "{{COURSE_NAME}} · Assessments"
tags: [{{COURSE_CODE}}, assessments]
sources:
  - onboarding interview, {{DATE}}
related:
  - "[[classes/{{COURSE_CODE}}/{{COURSE_CODE}}]]"
  - "[[shared/academic-calendar]]"
last_updated: {{DATE}}
---

# {{COURSE_NAME}} · Assessments

Every graded item in {{COURSE_NAME}} for {{TERM_NAME}}, with its date, format, and weight.

## Register

| Code | Item | Date | Format | Weight | Notes |
|---|---|---|---|---|---|
| A1 | <item name> | <Wed 2026-09-23 or TBC> | <format> | <weight> | |
| A2 | <item> | TBC | | | |

> **Codes:** A1, A2… are the codes for the major graded items in this course{{CODE_MAPPING_NOTE}}. Lighter layers (course skills, homework, behaviour) use CS1…, HW1…, LB1… if the framework has them.

## Framework

{{FRAMEWORK_TABLE}}

{{NOTICE_RULE_LINE}}

## Teacher notes

- **This register is the single source of truth for assessment dates.** Lesson plans, unit plans, and prose copy dates *from* here, and the publish engine's date lint holds them to it. A date changes here first, then everywhere that carries it.
- <Structurally teacher-only: announcement scheduling, marking windows, moderation plans, anything about individual students never gets written at all.>
- Rows created from the onboarding interview on {{DATE}}; dates marked TBC are waiting on a schedule source in `raw/{{COURSE_CODE}}/`.
- A `TBC` left in the table above will trip the publish tripwire, which is the intended behavior: an unfinished register should not reach students.
