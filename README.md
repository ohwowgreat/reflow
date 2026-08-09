# course-site-template

A publish engine that turns a teacher's course wiki into a password-gated student site — with a privacy model built so that **nothing publishes by accident, ever.**

The vault (created by the `course-wiki-setup` skill, or any wiki following its schema) is teacher-facing: planning notes, unconfirmed dates, internal rationale. This repo is the gate between that and the web. It is a [Quartz 4](https://quartz.jzhao.xyz) site plus four small modules:

| Module                                  | Job                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `sync.mjs`                              | Filter the vault into `content/`: allowlist, teacher-notes strip, link hygiene                   |
| `date-check.mjs`                        | **Blocking** date lint: weekday agreement, term window, holidays                                 |
| `reframe.mjs` + `providers.mjs`         | Rewrite each published page into student voice, cached; Anthropic or any OpenAI-compatible model |
| `auto-sync.mjs` + `install-autosync.sh` | Daily fail-closed auto-publish (macOS launchd)                                                   |
| `middleware.ts`                         | Site-wide password gate on Vercel (fails closed)                                                 |

## The safety chain, in order

1. **Allowlist.** A page ships only if its frontmatter says `publish: public`. No key, any other value, a typo — private. There is no exception list to maintain.
2. **Structural teacher-notes strip.** Everything from a page's `## Teacher notes` heading to the end of the file is removed before anything else happens. The failure mode is over-stripping, never leaking.
3. **Blocking date lint.** Every published date is checked against the vault's academic calendar page (`term_start` / `term_end` / `holidays` in its frontmatter): a weekday that doesn't match its date, a date outside the term, or a session on a holiday **aborts the run** before the model spends anything and before `content/` changes. Override deliberately with `DATECHECK=warn`.
4. **Reframe with tripwires.** The model rewrites surviving pages into student voice (it handles _tone_, never _secrecy_ — the filter already ran). Output is scanned for teacher-voice fragments and invented links; one corrective retry, then a loud ⚠ warning. Warned rewrites are never cached, so they retry every run until fixed.
5. **Fail-closed auto-publish.** `auto-sync.mjs` publishes nothing if the repo is dirty, if sync exits nonzero, or if the output contains any ⚠ — it notifies and retries next run.
6. **Password gate.** `middleware.ts` fronts every route on Vercel. No `SITE_PASSWORD` configured → the site serves nothing (503), not everything.

The reframe cache (`reframe-cache.json`, committed) keys on provider + model + prompt version + page body: unchanged pages cost zero model calls, so a daily publish of an unchanged vault is free.

## Setup

1. **Clone this repo** (one copy per site) and `npm ci` (Node 22+).
2. **Edit `wiki-site.config.json`** — the only file a deployment must touch:
   - `site.title`, `site.baseUrl`, `site.password` (gate on/off), `site.spelling` ("US" or "UK")
   - `vault`: absolute path to your vault's `wiki/` directory
   - `courses`: one entry per course — `dir` (e.g. `classes/bio10`), `name`, optional `cohort`
   - `provider`: see below
   - optional: `leakMarkers` (extra phrases that must never survive into student pages), `schedule.hour`
3. **Run a sync**: `node sync.mjs`. First run rewrites every public page (model cost); later runs only pay for changed pages.
4. **Preview**: `npx quartz build --serve` → http://localhost:8080 (no password gate locally; the gate is the Vercel middleware).
5. **Deploy**: push to GitHub, import into Vercel (build command and output dir are preconfigured in `vercel.json`), then `vercel env add SITE_PASSWORD`.
6. **Automate** (macOS): `./install-autosync.sh` registers a daily publish; it prints the one-time Keychain command for the API key.

## Model providers

`provider` in the config:

```jsonc
// Claude (default)
{ "kind": "anthropic", "model": "claude-opus-4-8", "apiKeyEnv": "ANTHROPIC_API_KEY" }

// Any OpenAI-compatible server: OpenAI, a school gateway, Ollama, LM Studio…
{ "kind": "openai-compatible", "baseUrl": "http://localhost:11434/v1",
  "model": "llama3.1:8b", "apiKeyEnv": "REFRAME_API_KEY" }
```

The cache keys on the provider, so switching models re-rewrites every page once (review the `content/` diff before pushing). Weaker models are usable here because the reframe stage is bounded: the deterministic filter runs first, the tripwires and the date lint run after, and the diff of `content/` is always the last review surface. `REFRAME=off node sync.mjs` publishes filter-only output (cached rewrites still used) with a loud warning.

`REFRAME_PILOT='<regex>'` stages a prompt or model change on a few pages without re-rewriting the whole site.

## Page-side conventions the engine understands

- `publish: public` — the allowlist key (the teacher sets it; the wiki agent never does).
- `## Teacher notes` — always a page's last section; structurally never published.
- `## Practice` on lesson pages — travels around the model untouched; `> **Answer:** …` blockquotes become tap-to-reveal answers.
- `hero: img/<file>` (+ optional `hero_alt`, `hero_caption`) — a full-width image plate from `quartz/static/img/` above the page. Only use images you hold the rights to publish.
- The academic calendar page (config `calendarPage`, default `shared/academic-calendar.md`) carries `term_start`, `term_end`, `holidays` in its frontmatter — the date lint's authority.

## Verifying an install

### The automated half

```bash
npm test
```

`filter.test.mjs` asserts the safety properties directly against `filter.mjs`, `reframe.mjs`, and `date-check.mjs`: the allowlist rejects every near-miss of `publish: public`, the teacher-notes strip truncates to end of file even when the section is misplaced, links to withheld pages never survive, internal frontmatter keys never ship, the leak tripwires fire on teacher voice and stay quiet on ordinary student prose, and the date lint catches wrong weekdays, out-of-term dates, and holidays.

**Treat a red test as a publish blocker, not a style nit.** Each one stands for something a teacher is trusting the pipeline with, so a failure means something that should have stayed on their machine is about to reach students.

The suite is mutation-checked: deliberately loosening the allowlist, stopping the teacher-notes strip at the next heading, dropping the holiday check, or letting withheld links survive each turns it red.

### The manual half

These need a real vault and a real deploy, so run them once after setup:

1. Running `node sync.mjs` twice with no vault changes is a byte-identical no-op (all pages from cache, no model spend).
2. `npx quartz build` succeeds and the local preview serves.
3. With the gate on and no `SITE_PASSWORD`, the deployed site returns 503, not content.
4. A page in `skipReframe` still gets the tripwires: plant "this vault" in one and confirm the ⚠, because "already in student voice" is a claim the engine verifies rather than trusts.
5. Read the `content/` diff of your first real sync before pushing. The diff is the last line of defense and the only one that catches a page that is safe but wrong.

## What this template deliberately does not do

No analytics. No student accounts or PII anywhere in the pipeline. No auto-publishing of images (the `hero:` key is a manual, rights-checked act). No publishing of anything a human did not mark public.
