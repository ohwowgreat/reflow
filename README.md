# course-site-template

A publish engine that turns a teacher's course wiki into a password-gated student site — with a privacy model built so that **nothing publishes by accident, ever.**

The vault (created by the `course-wiki-setup` skill, or any wiki following its schema) is teacher-facing: planning notes, unconfirmed dates, internal rationale. This repo is the gate between that and the web. It is a [Quartz 4](https://quartz.jzhao.xyz) site plus a handful of small modules:

| Module                                  | Job                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `sync.mjs`                              | Filter the vault into `content/`: allowlist, teacher-notes strip, link hygiene                   |
| `date-check.mjs`                        | **Blocking** date lint: weekday agreement, term window, holidays                                 |
| `reframe.mjs` + `providers.mjs`         | Rewrite each published page into student voice, cached; Anthropic or any OpenAI-compatible model |
| `auto-sync.mjs` + `install-autosync.sh` | Daily fail-closed auto-publish (macOS launchd)                                                   |
| `middleware.ts`                         | Site-wide password gate on Vercel (fails closed)                                                 |
| `server.mjs` + `ui/`                    | The local app: review, approve, upload, build, in a browser                                      |

## The safety chain, in order

1. **Allowlist.** A page ships only if its frontmatter says `publish: public`. No key, any other value, a typo — private. There is no exception list to maintain.
2. **Structural teacher-notes strip.** Everything from a page's `## Teacher notes` heading to the end of the file is removed before anything else happens. The failure mode is over-stripping, never leaking.
3. **Blocking date lint.** Every published date is checked against the vault's academic calendar page (`term_start` / `term_end` / `holidays` in its frontmatter): a weekday that doesn't match its date, a date outside the term, or a session on a holiday **aborts the run** before the model spends anything and before `content/` changes. Override deliberately with `DATECHECK=warn`.
4. **Reframe with tripwires.** The model rewrites surviving pages into student voice (it handles _tone_, never _secrecy_ — the filter already ran). Output is scanned for teacher-voice fragments and invented links; one corrective retry, then a loud ⚠ warning. Warned rewrites are never cached, so they retry every run until fixed.
5. **Fail-closed auto-publish.** `auto-sync.mjs` publishes nothing if the repo is dirty, if sync exits nonzero, or if the output contains any ⚠ — it notifies and retries next run.
6. **Password gate.** `middleware.ts` fronts every route on Vercel. No `SITE_PASSWORD` configured → the site serves nothing (503), not everything.

The reframe cache (`reframe-cache.json`, committed) keys on provider + model + prompt version + page body: unchanged pages cost zero model calls, so a daily publish of an unchanged vault is free.

## Setup

```bash
npm ci && npm run setup
```

That is the whole local setup. The wizard finds your vault on disk, reads the courses out of it, locates your calendar page and checks the term dates, asks the handful of things it cannot know, stores your API key in the Keychain, and runs the first build. Re-run it any time to change a setting rather than hand-editing JSON.

Then:

```bash
npm run app    # the app, at http://localhost:4600
npm start      # preview the student site at http://localhost:8080
npm run doctor # check the whole install, in plain language
```

## The app

`npm run app` opens a browser window. It is the whole job without a text editor:

- **Home** — where things stand and what to do next. One recommended step (build, put it online, or all caught up), then the four stages of the pipeline with live state. Unpublished pages are reported but never nagged about; leaving a page private is a choice, not a debt.
- **Review** — every page in the vault, with what a student would see (teacher notes already stripped). One button grants `publish: public`; the page shows any date problem that would block the build and any phrasing that would be flagged, before publishing rather than after.
- **Materials** — drag files into `raw/<course>/`. These are never changed and never published.
- **Publish** — runs the build, streams the log, says in one sentence whether anything reached students, and then offers **Put it online**: one click that snapshots the build and sends it to your host, with the git underneath it never surfacing. If the send fails, students keep seeing the previous version.

The server binds to `127.0.0.1` only, so it is not reachable from the school network. It writes exactly one thing to the vault: the `publish:` key on a page the teacher clicked. Everything else it does is read-only.

It is deliberately API-shaped (the UI calls endpoints, never the filesystem), which is what makes the next two steps cheap: an Electron wrapper reuses this server and this UI unchanged, and a hosted version reuses the same endpoints with different storage behind them.

**To put it online:** push to GitHub, import the repo into Vercel (build command and output directory are preconfigured in `vercel.json`), then `vercel env add SITE_PASSWORD`. **To publish daily by itself:** `./install-autosync.sh`.

When something is wrong, `npm run doctor` is the first thing to run. It checks Node, dependencies, settings, that the vault still exists, how many pages are marked public, that your courses still match real folders, that the calendar has term dates, whether your API key is reachable, whether the model endpoint answers, and whether the daily publish is ready — and prints the one command that fixes each problem.

<details>
<summary>Setting it up by hand instead</summary>

`wiki-site.config.json` is a plain file; the wizard just writes it for you.

- `site.title`, `site.baseUrl`, `site.password` (gate on/off), `site.spelling` (`"US"` or `"UK"`)
- `vault`: absolute path to your vault's `wiki/` directory
- `calendarPage`: vault-relative path to the calendar (default `shared/academic-calendar.md`)
- `courses`: one entry per course — `dir` (e.g. `classes/bio10`), `name`, optional `cohort`
- `provider`: see below
- optional: `leakMarkers` (extra phrases that must never survive into student pages), `linkRedirects`, `skipReframe`, `schedule.hour`

Then `node sync.mjs` to build. The first run rewrites every public page and costs model credits; later runs only pay for pages that changed.

</details>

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

`app.test.mjs` covers what the app _tells_ you: that a clean build is not reported as a failure and a failed one is not reported as clean, that a truncated log counts as failure rather than success, that the API key is resolved through one lookup shared by `doctor` and the publish path, and that no shipped template ships phrasing that would trip the engine's own tripwires on a teacher's first publish. It also checks the source files for stray control bytes, which have caused three separate bugs here and are invisible in every editor.

### The deployed half

The password gate is Vercel Edge Middleware, so it does not exist until the site is deployed. Nothing you run locally touches it. Once the site is up:

```bash
./verify-deployment.sh https://your-site.vercel.app
```

It checks the unauthenticated surface (every route redirects, no content leaks, external redirect targets are rejected), then signs in and checks cookie hygiene, that the cookie carries an HMAC rather than your password, that wrong passwords are refused, and that signing out clears the session. Then, signed in, it reads **every published page** and fails if any teacher-only phrasing is visible on it. That last check can only run behind the password, which is why nobody else can do it for you. Your password is read with `read -s`, so it never reaches argv, the process list, or your shell history — nobody else needs it to confirm the site is safe.

**Run this before you give the address to students.** A green run is the difference between believing the gate works and knowing it.

### The manual half

These need a real vault, so run them once after setup:

1. Running `node sync.mjs` twice with no vault changes is a byte-identical no-op (all pages from cache, no model spend).
2. `npx quartz build` succeeds and the local preview serves.
3. A page in `skipReframe` still gets the tripwires: plant "this vault" in one and confirm the ⚠, because "already in student voice" is a claim the engine verifies rather than trusts.
4. Read the `content/` diff of your first real sync before pushing. The diff is the last line of defense and the only one that catches a page that is safe but wrong.

## Measuring a pilot

```bash
npm run pilot          # both gates
npm run pilot edits    # edit rate only
npm run pilot tokens   # token spend only
```

Two of the concierge-pilot gates cannot be reconstructed after the fact, so the instrumentation has to be in place before the first onboarding:

**Edit rate** — "teachers materially edit under 30% of generated plans" needs the AI's draft recorded _before_ the teacher touched it. The vault's git history is that record, but only if the ingest commits its own output first, with a `Pilot-Draft: true` trailer. The generated `CLAUDE.md` instructs the agent to do exactly that. Approving a page (adding `publish: public`) is explicitly **not** counted as an edit; it is the approval step the whole design depends on.

**Token spend** — "under $100 per teacher" is summed from two places: the Claude Code transcripts for the vault (the ingest, which is most of the cost) and `pilot-usage.jsonl`, which the engine appends to on every sync.

When either gate cannot be measured, the report says so instead of printing a flattering zero. A `$0.00` total with no data reads as `NOT MEASURABLE`, not as a pass.

## What this template deliberately does not do

No analytics. No student accounts or PII anywhere in the pipeline. No auto-publishing of images (the `hero:` key is a manual, rights-checked act). No publishing of anything a human did not mark public.
