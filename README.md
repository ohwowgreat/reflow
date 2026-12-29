# Reflow

**Course planning that knows your calendar.** Every course in one AI-maintained
folder, planned against the real school calendar, recomputed when the schedule
breaks, and published page by page to a course site you own.

Landing page: https://reflow.classroomtools.io

> **Status: in a pilot.** Running on five real courses since July 2026. The
> planning half has a month of daily use behind it; the one-page-at-a-time
> approval step is newer and has been tested rather than run through a term.
> The cost of setting up a first vault is the number the pilot exists to find,
> and it is not one we can quote yet.

## The safety chain, in order

1. **Allowlist.** A page ships only if its frontmatter says `publish: public`. No key, any other value, a typo — private. There is no exception list to maintain.
2. **Structural teacher-notes strip.** Everything from a page's `## Teacher notes` heading to the end of the file is removed before anything else happens. Near misses count too: a heading of any level, or a line that is only a label, such as `### Teacher's notes`, `**Teacher notes**` or `Notes for the teacher:`. The sync says which page to tidy. The failure mode is over-stripping, never leaking.
3. **Blocking date lint.** Every published date is checked against the vault's academic calendar page (`term_start` / `term_end` / `holidays` in its frontmatter): a weekday that doesn't match its date, a date outside the term, or a session on a holiday **aborts the run** before the model spends anything and before `content/` changes. Override deliberately with `DATECHECK=warn`.
4. **Reframe with tripwires.** The model rewrites surviving pages into student voice (it handles _tone_, never _secrecy_ — the filter already ran). Output is scanned for teacher-voice fragments and invented links; one corrective retry, then a loud ⚠ warning. Warned rewrites are never cached, so they retry every run until fixed. If the flagged wording is real course content, add it to `allowPhrases` in the config. Dates get a stricter rule, because the lint in step 3 ran before the model did: every date in the rewrite must already be in the page it came from. If one still is not after the retry, the rewrite is dropped and the page publishes unrewritten, with a ⚠.
5. **Fail-closed auto-publish.** `auto-sync.mjs` publishes nothing if the repo is dirty, if sync exits nonzero, or if the output contains any ⚠ — it notifies and retries next run.
6. **Password gate.** `middleware.ts` fronts every route on Vercel. No `SITE_PASSWORD` configured → the site serves nothing (503), not everything. Thirty different wrong guesses from one network in fifteen minutes and it stops listening to that network until the time is up; see [Hosting](#hosting-one-time-setup) for what that does not cover.
7. **Private repository.** The password protects the site, not the repository the site is built from, and `content/` is committed there in full. Both ways of publishing check first, and refuse to send a password-protected site to a repository strangers can read. Override deliberately with `PUBLIC_REPO=allow`.

The reframe cache (`reframe-cache.json`, committed) keys on provider + model + prompt version + page body: unchanged pages cost zero model calls, so a daily publish of an unchanged vault is free.

## Setup

1. Install [Node](https://nodejs.org), version 22 or newer.
2. Get this project: on its GitHub page, **Code → Download ZIP**, and unzip it somewhere it can stay. (Or clone it, if you use git.)
3. Double-click **Start Reflow** in the folder: `Start Reflow.command` on a Mac, `Start Reflow.bat` on Windows. The first time, it spends a few minutes installing what it needs. Then it opens in your browser.

   A Mac may refuse to open a downloaded file the first time. Go to **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway**.

4. Answer the questions on the page. Only your school and one class are needed. Term dates and the key for your AI can wait: the dashboard reminds you, and **Settings** is where they go.

Double-click it again any day to open Reflow. It works in the window that appears, so keep that open while you use it.

If the page finds a vault you already have, it offers to use it as it is. Otherwise it **builds one from nothing** in `Documents/Courses`, from `vault-templates/`: the schema (`CLAUDE.md` and `AGENTS.md`), a machine-readable academic calendar, and one overview and one assessment-register skeleton per course, all born private, with git history from the first commit if git is installed. It never writes into a folder that has something else in it. Lesson and unit plans are deliberately not made; they come from your real materials, so they are grounded rather than invented.

A key is checked with its provider before it is saved, which costs nothing. It is kept in the Keychain on a Mac, and in a local `.env` on Windows and Linux.

From a terminal, `npm ci && npm run app` does the same. `npm run setup` is a longer version that asks for everything, such as grading categories, meeting times, a different Claude model, or no site password. Run it any time to change one of those.

Other commands:

```bash
npm run app    # the app, at http://localhost:4600
npm start      # preview the student site at http://localhost:8080
npm run doctor # check the whole install, in plain language
```

## The app

**Start Reflow** opens the app; `npm run app` starts it from a terminal and prints its address, http://localhost:4600. It is the whole job without a text editor. A chip in the header always says where the pipeline stands (nothing published yet, build needed, not online yet, no host connected, or all caught up) and jumps to Publish.

- **Dashboard** — where things stand and what to do next. One recommended step (add files, build, put it online, connect a host, or all caught up), then counts for the whole vault, a card per course showing how many of its pages are live and how many are flagged, and recent activity read from the vault's own `log.md`. Unpublished pages are reported but never nagged about; leaving a page private is a choice, not a debt.
- **Courses** — one view per course in the sidebar, plus **Shared** for the calendar and every page that sits outside a course. Pages are grouped into overview, units, lessons, and assessments, each marked Live or Private, with a chip for any date problem that would block the build and any phrasing that would be flagged, before publishing rather than after. Opening a page gives three things:
  - **Student view** — the page as formatted text, with its Teacher notes already cut. For a page in your last build, this is the wording students actually get. For any other, it is the page before the rewrite, and **See the student wording** runs the rewrite on that one page so you can read it before deciding. That sends the page to your AI provider (without its Teacher notes) and uses a little credit, so it asks first. Nothing is published, and building the page unchanged reuses the same wording for free.
  - **Edit** — the page body in a plain text box, Teacher notes included. Saving leaves the frontmatter alone. If the page changed on disk while you were editing (in Obsidian, or by your AI), nothing is overwritten: the app shows both versions and you choose.
  - **Publish to students** / **Remove from site** — sets or clears `publish: public`. Nothing reaches students until the next build is put online.
- **Your files** — each course page (and Shared) has a place to drop files. Adding a file only stores it; **Read new files** has your AI make sense of it. It lists what would be sent and the estimated cost first, like drafting does, then reads the files one at a time. You get two things:
  - **A private note on each file**, saved under `source-notes/` in that course: what it is, its main points, its dates and graded work, and where it disagrees with your pages. Notes can never be published, even with `publish: public` set by hand, because one may describe a test. A file that has not changed is not offered again, and a note never replaces an earlier one.
  - **Suggested changes** to the course overview, the assessment register and the unit plans, at most five per file. Each shows the lines before and after, with **Accept** and **Skip**. Nothing changes until you accept, and a suggestion whose lines you have since edited can no longer be accepted. Teacher notes are never sent, so no suggestion can touch them. Plans under `prior-plans/` get a note but suggest nothing.

  What can be read:
  - **PDF, Word (`.docx`), PowerPoint (`.pptx`) and text files.** Their text is taken out on your computer. Slides come with their speaker notes; pictures on them are left out, and the app says so when a whole slide is one.
  - **Scans and photos** (scanned pages in a PDF, JPEG, PNG, WebP or TIFF, up to 40 pages a file). These have no text, so pictures of those pages are sent and your AI copies the words out. The copy is kept in `scan-text/` on your computer, never committed, so each page is paid for once and can be used when drafting. You can delete that folder at any time. The AI is told to leave out students' names and marks from the copy, but the picture itself is sent as it is. A location or date your phone stored in a photo is not. Notes made this way say so: check names, numbers and dates against the original. Your AI model must be able to look at pictures; all current Claude models can.
  - Older and other formats (`.ppt`, `.doc`, Keynote, HEIC photos, spreadsheets) are stored, and the app says what to save them as.

  Leave out files that name students.

- **Ask your files** — ask a question in your own words, about one course or all of them, and get a short answer with its sources. Under each answer is the passage it rests on, with the file and page. The app looks for those words in the file itself, and says so if they are not there; dates that were in nothing it was given are pointed out too. You can ask follow-ups, and **Save this answer** keeps it as a private page under `saved-answers/`, which can never be published.

  It looks in the files your AI has already read, and in your planning pages without their Teacher notes. A file you have not had read, or that has changed since, is left out and listed. So there is no list to confirm before each question: the screen always shows what is looked in, where it goes and roughly what a question costs. When a course has more than fits in one request (about 120,000 characters), your AI first picks from a list of what there is, only the best-matching parts are sent, and the answer says so. In that case something can be missed, so asking about one course works better than asking about all.

- **Check for disagreements** — on any course (and Shared), once your AI has read a file there. It compares those files and your planning pages with each other and lists three kinds of thing: two passages that cannot both be true, a `TBC` that something else answers, and a test, deadline or requirement in a file that your pages do not have. Like drafting, it lists what would be sent and the estimated cost first.

  Each one shows the passages it rests on. The app looks for those words in your files, and leaves out any finding whose words are not there. Where your material settles what is right, there is a suggested fix with the usual **Accept** and **Skip**. **Not a problem** removes a finding, and later checks are told not to raise it again. A finding goes by itself once the wording it was about has changed. The last list is kept in `course-checks.json` on your computer, never committed.

  Broken links and dates that clash with your calendar are listed too, without using your AI. Files under `prior-plans/` are left out, since they are meant to differ. A very large course is compared in parts, always against its overview, assessments, unit plans and calendar; two files in different parts are not compared with each other, and the app says when that happens.

- **Draft a plan** — on any course, your AI writes a first version of one unit or lesson plan from your own files. It works in three steps, and you can stop at each:
  1. Say what the plan covers, tick the files to build it from (a scan or photo has to be read first), and give the first date if you know it. For a unit, choose the days the course meets and the app works out the session dates itself, skipping holidays and stopping at the end of term.
  2. **Check what will be sent** reads the files on your computer and lists exactly what would go to your AI provider: the text of those files, and the calendar, course overview, assessment register, neighbouring plan and notes on your other files from your vault, without their Teacher notes. It also estimates the cost. Nothing is sent until you press **Send and write the draft**.
  3. Read the draft. Anything in it that looks made up is listed at the top: a date or web address that was in nothing you gave it, a wrong weekday, a session left out, a blank left unfilled. Ask for changes, discard it, or **Save as a private page**.

  Saving only ever adds a new page, which is private until you publish it. It also adds the page to `index.md` and `log.md`, and, if the vault is a git repository, commits those three files as the AI's own draft, so `npm run pilot` can tell what you changed afterwards. Leave out files that name students.

- **Creating and removing courses** — the `+` beside Courses in the sidebar asks for a name, a short code, an optional year or group and meeting times, and a style (seminar or studio). It makes the same course setup would: the planning folders, an overview and an assessment register (both born private), the `raw/<code>/` intake folders, the course's entry in `wiki-site.config.json`, and its lines in the vault's own records (the course table in `CLAUDE.md`, `index.md` and `log.md`). If you have rearranged one of those pages so the app cannot find its place, it leaves the page alone and tells you. **Remove course** asks you to type the course's name, then moves its pages and source files to the vault's `.trash/` folder, where they can be recovered. Students keep seeing the current site until you build and put the change online.
- **Files** — every planning page and source file in one list, searchable and filterable by kind and course. Drop files in to add them to `raw/<course>/`; originals are never published. Adding never replaces: a different file under a name that is already taken is refused, with a message saying to move the existing one to Trash or rename the new one. Files can be up to 4 GB. A source file can be downloaded, or moved to `.trash/files/`.
- **Publish** — two steps. **Build** says how many pages will go to students, warns up front if a live page has a date problem that will stop the build, streams the log, and then says in one sentence whether anything was written for students. **Put it online** is one click that snapshots the build and sends it to your host, with the git underneath it never surfacing. It refuses if your pages have changed since the build, so a page you have taken down cannot go back out with an old one. If the send fails, students keep seeing the previous version.
- **Settings** — the term's dates and holidays, the key for your AI, and the name, address and spelling of your class site. Saving the dates changes your calendar page in both places it keeps them: the frontmatter the date check reads, and the tables below. If you have rearranged that page, it says which part to edit yourself.

The server binds to `127.0.0.1` only, so it is not reachable from the school network, and it refuses requests that come from any other web page open in your browser. It changes the vault only in response to something you clicked:

- the `publish:` key on a page you published or removed;
- a page's body, when you save an edit;
- a note on each file you had read, with its lines in `index.md` and `log.md` and a commit of those files;
- the lines a suggestion showed you, when you accept it, with a line in `log.md` and a commit of both;
- a plan you drafted, when you save it, with its lines in `index.md` and `log.md` and a commit of those files;
- a new course's folders and its two starter pages, and the lines about a course in `CLAUDE.md`, `index.md` and `log.md` when you create or remove one;
- your calendar page's dates, when you save them in Settings, with a line in `log.md`;
- files you add under `raw/<course>/`;
- moves into `.trash/` when you remove a course or a source file. Nothing is deleted outright.

Creating or removing a course also rewrites the `courses` list in `wiki-site.config.json`, and Settings the `site` part. A build never writes to the vault: it writes `content/` and `reframe-cache.json` in this folder. Previews are kept in `preview-cache.json`, which is never committed, because a page you only previewed is still private. Suggestions waiting for an answer are kept the same way, in `pending-changes.json`.

It is deliberately API-shaped (the UI calls endpoints, never the filesystem), which is what makes the next two steps cheap: an Electron wrapper reuses this server and this UI unchanged, and a hosted version reuses the same endpoints with different storage behind them.

### Hosting (one-time setup)

**The repository must be private.** Every published page is committed to it, so a public one hands out the whole site without the password. A fresh copy of this project still points at the project's own public repository, so the app refuses to send anything until you connect one of your own:

1. Create an empty **private** repository on GitHub. If you downloaded Reflow as a ZIP, also run `git init -b main && git add -A && git commit -m "My site"` in its folder: publishing needs git.
2. Point this folder at it, then send it once:

   ```bash
   git remote set-url origin https://github.com/YOU/YOUR-SITE.git
   ```

   ```bash
   git push -u origin main
   ```

   If this folder has no `origin` yet, use `git remote add origin` in place of `git remote set-url origin`.

3. Import that repository into Vercel. The build command and output directory are preconfigured in `vercel.json`.
4. Set the class password, then redeploy so it takes effect:

   ```bash
   vercel env add SITE_PASSWORD
   ```

After that, putting a build online is the one click in the Publish view. Put the site's address in Settings and the app links to it from the header.

**Choose a long password.** Three or four random words are easy to read off a whiteboard and hopeless to guess. The limit on wrong guesses is counted in memory by each running copy of the gate, so it slows a determined guesser rather than stopping one. For a count kept by the host itself, add a rate limit rule in Vercel under your project's Firewall: path equals `/login`, method equals `POST`, 100 requests per 10 minutes by IP address. Everyone at school usually shares one address, so set it above the number of students who might sign in at once.

**To publish daily by itself** (macOS): `./install-autosync.sh`.

When something is wrong, `npm run doctor` is the first thing to run. It checks Node, dependencies, settings, that the vault still exists, how many pages are marked public, that your courses still match real folders, that the calendar has term dates, whether your API key is reachable, whether the model endpoint answers, and whether the daily publish is ready — and prints the one command that fixes each problem.

<details>
<summary>Setting it up by hand instead</summary>

`wiki-site.config.json` is a plain file; setup just writes it for you.

- `site.title`, `site.baseUrl`, `site.password` (gate on/off), `site.spelling` (`"US"` or `"UK"`)
- `vault`: absolute path to your vault's `wiki/` directory
- `calendarPage`: vault-relative path to the calendar (default `shared/academic-calendar.md`)
- `courses`: one entry per course — `dir` (e.g. `classes/bio10`), `name`, optional `cohort`
- `provider`: see below
- optional: `leakMarkers` (extra phrases that must never survive into student pages), `allowPhrases` (course vocabulary the tripwires should ignore, such as `"TBC treatment"` in a biology course; keep each phrase as specific as you can), `linkRedirects`, `skipReframe`, `schedule.hour`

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

`filter.test.mjs` asserts the safety properties directly against `filter.mjs`, `reframe.mjs`, and `date-check.mjs`: the allowlist rejects every near-miss of `publish: public`, the teacher-notes strip truncates to end of file even when the section is misplaced or its heading is a near miss, links to withheld pages never survive, internal frontmatter keys never ship, the leak tripwires fire on teacher voice and stay quiet on ordinary student prose, and the date lint catches wrong weekdays, out-of-term dates, and holidays.

**Treat a red test as a publish blocker, not a style nit.** Each one stands for something a teacher is trusting the pipeline with, so a failure means something that should have stayed on their machine is about to reach students.

The suite is mutation-checked: deliberately loosening the allowlist, stopping the teacher-notes strip at the next heading, dropping the holiday check, or letting withheld links survive each turns it red.

`app.test.mjs` covers what the app _tells_ you: that a clean build is not reported as a failure and a failed one is not reported as clean, that a truncated log counts as failure rather than success, that the recommended next step is the right one (an unbuilt change outranks everything, and unpublished pages never become a nag), that the API key is resolved through one lookup shared by `doctor` and the publish path, and that no shipped template ships phrasing that would trip the engine's own tripwires on a teacher's first publish. It also checks the source files for stray control bytes, which have caused three separate bugs here and are invisible in every editor.

`course-workspace.test.mjs` covers creating and removing a course: that one made in the app matches one made by setup, that its pages carry no `publish:` key, that the vault's own records learn of it and forget it, and that a removed course lands in `.trash/` with its pages and source files.

`server.test.mjs` and `publish.test.mjs` run the real thing in a temporary folder. The first starts the app and checks what it does to a vault: a save never lands on top of a newer version, publishing approves the text that was on screen, and a preview publishes nothing. The second runs both ways of publishing against a git remote: an out-of-date build is refused, and the automatic publish sends nothing when there is anything to look at.

`build.test.mjs` builds a whole site and reads it as a browser would: nothing private is anywhere in it, search index and feed included, and no page loads anything from another site.

Every push runs all of this on Linux, macOS and Windows (`.github/workflows/ci.yml`). The daily publish is a macOS job, so its tests are skipped on Windows.

`plan-draft.test.mjs` and `source-text.test.mjs` cover drafting: a reply cannot publish itself, link to a page that is not there or slip in a date nobody gave it, and Teacher notes are never sent. `source-notes.test.mjs` covers reading files: a suggestion must match the page exactly or it is dropped, it cannot reach Teacher notes, and a note cannot be published.

The other safety properties have a file each. `reframe.test.mjs`: a date the model changes never publishes, and respelling one is not mistaken for a change. `request-guard.test.mjs`: the local app answers itself and nobody else's web page. `host-visibility.test.mjs`: a password-protected site is never sent to a public repository, and not knowing counts as no. `middleware.test.ts`: the password gate and its limit on guesses. `providers.test.mjs`: a missing key, a rejected key or no connection stops the build with a plain explanation.

### The deployed half

The password gate is Vercel Edge Middleware. The tests above call it as a function; only the deployed site shows that it is really in front of every page. Once the site is up:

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

**Token spend** — "under $100 per teacher" is summed from two places: the Claude Code transcripts for the vault (the ingest, which is most of the cost) and `pilot-usage.jsonl`, which the engine appends to on every sync. If the transcripts are missing, or a model has no price in `pilot.mjs`, the report says the gate is not measurable rather than passing it.

When either gate cannot be measured, the report says so instead of printing a flattering zero. A `$0.00` total with no data reads as `NOT MEASURABLE`, not as a pass.

## What this template deliberately does not do

No analytics, and nothing on the student site is loaded from another company: fonts, maths and diagrams are served by the site itself, so opening a page tells no one else who opened it. (Links and videos you put on a page yourself still go where they go.) No student accounts or PII anywhere in the pipeline. No auto-publishing of images (the `hero:` key is a manual, rights-checked act). No publishing of anything a human did not mark public.
