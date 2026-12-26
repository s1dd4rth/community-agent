# community-agent, Plan 3 of 3: Close-out and the agent kit — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After the day, an organiser (or their agent) can do all of this: collect feedback from every kind of event, issue certificates by a rule that counts talks, email Google Developer badge links, produce a post-event report where every figure has its denominator, and drive all of it through skills shipped in the repository. A public demo shows it to the next organiser.

**Architecture:** Builds on Plans 1 and 2.
- **Feedback** moves from participant codes to the pass, so it works at a meetup.
- **Certificates** are decided by a small rule language evaluated over Plan 2's `talksAttended` and the door check-ins. Each is rendered on request as a PDF by `pdf-lib`: no headless browser, and nothing is stored. Certificates are emailed as a signed link, never as an attachment.
- **The report** is one module that reads only what the event switched on and writes Markdown.
- **Skills** are plain `SKILL.md` files that call the same CLI commands.

**Tech Stack:** Node 22, ES modules, Postgres/PGlite, React + Vite, `node:test`. One new runtime dependency: `pdf-lib` (MIT, pure JS, no native code), for certificates.

**Spec:** `docs/superpowers/specs/2026-12-15-community-agent-design.md`. The relevant sections:
- "Every event type": feedback and the post-event report
- "Conference": certificates and Google Developer badges
- "How the agent drives it": `report`, the skills and `AGENTS.md`
- "Decisions on the data model": certificates are configured, not coded
- "Success": the demo
- "Constraints": the buildathon-agent README pointer

**Base:** branch `close-out` from `conference-day` (Plan 2's PR), or from `main` once that has merged.

## Global Constraints

- Everything in Plans 1 and 2's Global Constraints still holds.
- New feature ids:
  - `certificates`: pre-ticked for `conference`; needsAny `checkin`, `talkCheckin`; no new tables (eligibility is computed and sends go in `mail_sends`).
  - `badges`: pre-ticked nowhere; no needs; no tables.
- `feedback` changes: pre-ticked for **all three types**, `needs: ['teams']` is replaced by `needsAny: ['registration', 'import', 'teams']`. This restores the spec's "every event type" and reverses Plan 1's Ruling 11.
- **Count talks, not minutes.** No certificate rule may mention minutes; the rule validator rejects a `minutes` key with a message saying why.
- Certificates and feedback are reached through signed links using `signScoped('<scope>', subject)` from `lib/badges.js`. Subjects are `reg:<id>`, `vol:<id>`, `spk:<key>`. A guessed or unsigned link gets the same 404 as a page that does not exist.
- Every email command keeps the order: dry run, then `--test <address>`, then `--send --confirm <N>`. This includes `certificates send`, and `send` with the new placeholders.
- The report states a denominator for every figure and the source table for every section. When a feature is off, its section reads "Not collected (<feature> was off)" rather than showing a zero.
- Pushing to GitHub, opening PRs, deploying the demo, and changing the buildathon-agent repository each need the owner's yes at the step that says STOP.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not run prettier.

## Review Focus

1. **A name that the PDF font cannot draw** (Tamil, Devanagari or emoji with the standard Helvetica) must never produce a blank or garbled certificate. The dry run lists those people by registration id as `needs a font`. They are left out of the send, and the config option `certificates.font` (a TTF path) fixes it. Test in Task 3.
2. **A person with two passes** (a buyer with two tickets, both checked in) gets one email listing both certificate links, not two emails, and not one link. Test in Task 4.
3. **A rule satisfied only by an accepted missed-scan report** must count, and a declined one must not. Test in Task 2.
4. **The report run before anything is collected**, the evening before the event, must print every section with zeros and their denominators, or "Not collected", and never throw. Test in Task 6.
5. **A skill that names a command or flag that does not exist** must fail the test suite, so the skills cannot drift from the CLI. Test in Task 7.

---

### Task 1: Feedback for every event type, keyed on the pass

**Files:**
- Modify:
  - `lib/features.js`
  - `lib/feedback.js`: `linkFor` and `checkLink` take a subject (`reg:<id>` or a participant code), and summary denominators come per event
  - `lib/http/routes/feedback.js`
  - `src/pages/Feedback.jsx`, `src/pages/FeedbackSummary.jsx`
  - `lib/cli/send.js`: a `feedback_url` placeholder, signed per registration
  - `lib/screens.js`
  - `docs/MIGRATION.md`
- Test: extend `test/feedback.test.mjs`; `test/feedback-meetup.test.mjs`

**Interfaces:**
- `feedbackUrl(siteUrl, subject): string` is `<site>/feedback?k=<subject>&s=<signScoped('feedback', subject)>`. The old participant-code links (`?c=&s=`) keep working for hackathons.
- `submit(subject, { role, ratings, answers, eventSlug })`. The subject is stored in `subject_key` as given, and the existing per-event unique index still applies.
- `summary({ eventSlug })` returns `{ responses, invited, checkedIn, questions }`:
  - `invited` is the `mail_sends` rows of kind `feedback:<event>`;
  - `checkedIn` is the door check-ins, or `null` when check-in is off.
- The questions are config `events[i].feedback.questions` when set. Otherwise they are the current defaults, with the hackathon-only ones (team, mentor) shown only when `teams` is on.

- [ ] **Step 1: Write failing tests:**
  - `a meetup with feedback on validates without teams`.
  - `a signed pass link opens the form and submits once`. A second submit replaces the first and the count stays 1.
  - `an unsigned or wrong-event link is 404`.
  - `the summary of a meetup reads responses of invited and of checked in`.
  - `send --template feedback --to checked-in renders feedback_url per person`.
  - `hackathon participant-code links still work`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"Feedback for every event type, from the pass (restores the spec; reverses Plan 1 Ruling 11)"`.

### Task 2: Certificate rules and eligibility

**Files:**
- Create: `lib/certificates/rules.js`, `lib/certificates/eligible.js`
- Modify: `lib/features.js`, `lib/config.js` (validate `events[i].certificates`), `community.config.example.js`
- Test: `test/certificate-rules.test.mjs`

**Interfaces:**
- Config: `events[i].certificates = { kinds: { participation: { rule, title, wording, signatories: [{ name, role, signature? }], background? }, volunteer: {...}, speaker: {...} }, font?: 'path/to/font.ttf' }`.
  - `wording` may use `{{name}}`, `{{event_title}}`, `{{date}}`, `{{talks}}` (the count of talks attended).
  - `signature` and `background` are image paths (PNG or JPEG) relative to the project.
- Rule grammar:
  - `{ door: true }`: a door check-in.
  - `{ talks: N }`: at least N countable talks attended.
  - `{ talks: N, of: 'all' }`: every countable talk in the agenda, which suits a single-track event.
  - `{ anyOf: [rule…] }` and `{ allOf: [rule…] }`.
  - The `volunteer` and `speaker` kinds take no rule: every confirmed volunteer or speaker is eligible.
  - The validator rejects `minutes` with: `certificates.kinds.participation.rule: rules count talks, not minutes (a day that runs late makes a minutes rule unfair)`.
- `parseRule(raw, path): Rule` (throws naming the path) and `evaluate(rule, facts): boolean`, where `facts = { door: boolean, talks: number, totalTalks: number }`.
- `eligible(eventSlug, kind): Promise<{ people: { subject, name, email, facts }[], considered: number, reasons: Record<string, number> }>`. For `participation`:
  - `considered` counts confirmed registrations;
  - `facts.talks` comes from Plan 2's `attendance` and `talksAttended` over `talk_scans`, accepted missed reports included, because they are `talk_scans` rows;
  - `reasons` counts why people missed out (`no door check-in`, `2 of 3 talks`).

- [ ] **Step 1: Write failing tests:**
  - `door OR 3 talks` passes a person with no door check-in and 3 talks, and fails one with 2 talks.
  - `talks of all on a two-talk agenda` needs both.
  - `minutes is rejected with the reason`.
  - `an accepted missed report makes a person eligible; a declined one does not`.
  - `eligible reports considered and reasons`, so the dry run can say `412 of 520 registered qualify; 96 no door check-in or talks, 12 had 2 of 3 talks`.
  - `a warm-up session is not a talk`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"Certificate rules: door and talk counts, never minutes"`.

### Task 3: The certificate PDF, rendered on request

**Files:**
- Create: `lib/certificates/pdf.js`, `lib/http/routes/certificate.js`, `test/fixtures/certificates/signature.png`, `test/fixtures/certificates/background.jpg` (both made by the test helper, never real signatures)
- Modify: `package.json` (add `pdf-lib`), `lib/screens.js` (a server route, not a screen)
- Test: `test/certificate-pdf.test.mjs`

**Interfaces:**
- `renderCertificate({ kind, name, eventTitle, date, talks, config }): Promise<Uint8Array>` returns an A4 landscape page with:
  - the background, scaled to cover;
  - the title;
  - the name, auto-shrunk to fit 80% of the width;
  - the wording;
  - up to three signatories (image, name, role) along the bottom.
  
  It uses the standard Helvetica unless `certificates.font` is set, in which case that TTF is embedded with `pdf-lib`'s `embedFont`, after `@pdf-lib/fontkit` is registered.
- `drawable(name, font): boolean`: whether every character of the name encodes in the font. A name that does not encode throws `NeedsFont` from `renderCertificate`.
- `GET /certificate?k=<kind>&u=<subject>&s=<sig>` returns `application/pdf` with `content-disposition: inline; filename="<event>-<kind>.pdf"`. The response is 404 when:
  - the signature is bad;
  - the person is not eligible now;
  - the feature is off.

  Eligibility is re-checked on every request, so a certificate never outlives a correction.

Ruling recorded here: a link instead of an attachment.
- **Why:** the mail layer has no attachment support across its four providers. A link also keeps sends batchable, and keeps the certificate correct if the attendance data is corrected.
- **Cost if wrong:** some people expect a PDF in the email. Adding attachments to `resend` and `smtp` later does not reshape anything.

- [ ] **Step 1: Write failing tests:**
  - `a certificate renders as a one-page PDF that starts with %PDF and contains the name` (check the text with `pdf-lib` load or search the uncompressed content).
  - `a long name shrinks to fit`.
  - `a Tamil name with the default font throws NeedsFont; with a fixture TTF it renders` (use a small open-licence Latin+Tamil subset font committed under `test/fixtures/fonts/` with its licence file, or skip the second half with a clear message if no such font can be committed).
  - `the route re-checks eligibility`: a person made ineligible after the link was signed gets 404.
  - `a bad signature is 404, not 401`.
- [ ] **Step 2–4:** Run → FAIL, `npm install pdf-lib @pdf-lib/fontkit`, implement, run → PASS.
- [ ] **Step 5:** Commit `"Certificates as PDF, rendered on request with pdf-lib, no headless browser"`.

### Task 4: `certificates` command and the badge emails

**Files:**
- Create: `lib/cli/certificates.js`, `templates/certificate.txt`, `templates/certificate-volunteer.txt`, `templates/badge.txt`
- Modify: `lib/cli/index.js`, `lib/cli/send.js` (placeholders `badge_url`, `album_url`, `certificate_urls`), `lib/features.js` (`badges`), `lib/config.js` (`events[i].badges = { attendee?, speaker?, volunteer? }`, each a URL)
- Test: `test/cli-certificates.test.mjs`, extend `test/cli-send.test.mjs`

**Interfaces:**
- `community-agent certificates --event <slug> --kind <participation|volunteer|speaker> [--sample <dir>] [--test <address>] [--send --confirm <N>]`:
  - The dry run prints `N of M qualify`, the reasons breakdown, and `K need a font (ids …)`, and writes one sample PDF plus one rendered email to `.data/previews/`.
  - `--send` emails one message per address, listing every certificate link that person holds (one per pass), with ledger kind `certificate:<event>:<kind>`. Anyone who already received it is skipped and counted.
- Badges go through the generic `send`:
  - `badge_url` resolves from `events[i].badges` by segment: `checked-in`/`registered` → `attendee`, `speakers` → `speaker`, `volunteers` → `volunteer`, falling back to `attendee`.
  - The dry run refuses when the URL for the segment is missing, naming the config key.
  - `album_url` is `events[i].album`, refused when missing.

- [ ] **Step 1: Write failing tests:**
  - `a buyer with two qualifying passes gets one email with two links`.
  - `the dry run names people who need a font and leaves them out of N`.
  - `--confirm with a stale count is refused with the new count`.
  - `a second send skips everyone already sent` and says so.
  - `badge_url for speakers uses badges.speaker`.
  - `a badge send with no badges config is refused naming events[0].badges.attendee`.
  - `the volunteer certificate goes to confirmed volunteers only`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"certificates command and Google Developer badge emails, through the guarded send"`.

### Task 5: Plan 1 follow-up the demo needs

**Files:**
- Modify: `api/index.js` and `lib/http/app.js` (call `applyDemoEnv` on the Vercel/app path when `DEMO_MODE` is on, as `server.mjs` already does)
- Test: extend `test/demo-env.test.mjs`

- [ ] **Step 1: Write the failing test** `the Vercel entry with DEMO_MODE=1 uses the demo admin token and the console provider`: import `api/index.js` with a real-looking `ADMIN_TOKEN` in the environment, and assert that `/api/demo` publishes `demo-admin-do-not-reuse`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"Demo on Vercel uses the demo's own credentials (Plan 1 deferred minor)"`.

### Task 6: The post-event report

**Files:**
- Create: `lib/report.js`, `lib/cli/report.js`
- Modify: `lib/cli/index.js`
- Test: `test/report.test.mjs`

**Interfaces:**
- `community-agent report --event <slug> [--out <file.md>] [--json]`. Without `--out`, the report goes to stdout.
- `buildReport(eventSlug): Promise<{ sections: { id, title, source, rows: { label, value, of, note? }[], note? }[] }>` and `toMarkdown(report): string`.
- The sections, in this order. Each one is present only when its feature is on; otherwise it shows the "Not collected" line.
  - **Registration:**
    - registrations by source, of the total;
    - addresses, of registrations;
    - email typos caught at sign-up, where recorded.
  - **Arrival:** door check-ins, of registered; by hour.
  - **Talks:** per session, checked in of registered, and checked out of checked in. Overall, the people at one talk or more, of those checked in at the door.
  - **Ratings:** per session, ratings of checked in, the mean, and the top three tags.
  - **Missed scans:** accepted, declined and open, of reported.
  - **Feedback:** responses of invited, and responses of checked in.
  - **Certificates:** sent of qualifying, and qualifying of registered.
  - **Mail:** per ledger kind, sent; opt-outs of the total addressed.
  - **Hackathon,** when `teams` is on: teams, proposals and judged, each of the total.
- Every row has `of`. When a denominator is genuinely unknown, `of: null` renders as "(no denominator: <why>)", and a test fails any section that produces one without `note`.
- Names, emails and comments never appear in the report. Rating comments are counted, not quoted.

- [ ] **Step 1: Write failing tests:**
  - `a report before the event has every section and no throw`.
  - `a feature that is off reads Not collected`.
  - `every row has a denominator or a note`, checked over the demo seed.
  - `no email address or name from the seed appears in the Markdown`.
  - `talks section matches the ratings summary's checked_in`.
  - `--json and Markdown agree`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"report: the post-event report in Markdown, every figure with its denominator"`.

### Task 7: Skills and the operating brief

**Files:**
- Create:
  - `.claude/skills/community-setup/SKILL.md`
  - `.claude/skills/import-attendees/SKILL.md`
  - `.claude/skills/send-email/SKILL.md`
  - `.claude/skills/run-the-day/SKILL.md`
  - `.claude/skills/close-out/SKILL.md`
- Modify: `AGENTS.md` (conference day, certificates, report, skills index), `README.md` ("Using it with an agent")
- Test: `test/skills.test.mjs`

**Interfaces:**
- Each `SKILL.md` has frontmatter `name` and `description`, then steps that are CLI commands. Each skill does the following:
  - **community-setup:** asks the `init` questions and runs `init`, then `setup`, then `npm run demo`.
  - **import-attendees:** `import` dry run, shows the counts and warnings, then `--commit` after the person says yes.
  - **send-email:** template choice, dry run, shows the preview file, `--test` to the person's own address, then `--send --confirm N` only after a yes to that count.
  - **run-the-day:** `agenda import`, `crew add` per hall, `status` every hour, `missed` review.
  - **close-out:** `missed` until none are open, `certificates` dry run → test → send, `send --template feedback`, `send --template badge` if badges are configured, then `report --out`.
- Rules every skill states:
  - Never `--send` without the person's yes to the printed count.
  - Never paste attendee names or addresses into chat.
  - Quote denominators.
  - Report only what the command printed.

- [ ] **Step 1: Write the failing test** `every command and flag a skill mentions exists`. It does three things:
  - parses every `community-agent <words> --<flag>` in `.claude/skills/**/SKILL.md` and `AGENTS.md`;
  - checks each command against `COMMANDS` in `lib/cli/index.js` and each flag against that command's `USAGE`;
  - checks that each skill names `--send` only after a line containing `--test`.
- [ ] **Step 2–4:** Run → FAIL, write the skills and the brief, run → PASS.
- [ ] **Step 5:** Commit `"Claude Code skills for setup, import, send, the day and close-out; AGENTS.md extended"`.

### Task 8: The public demo and the buildathon-agent pointer

**Files:**
- Modify: `README.md` (demo link, "Deploy your own" steps for Vercel + Neon), `vercel.json` if needed, `lib/demo.js` (a demo home that offers three tours: a meetup, a conference and a hackathon)
- In a clone of `s1dd4rth/buildathon-agent` on branch `point-to-community-agent`: `README.md` gets a notice at the top: "buildathon-agent has grown into community-agent: hackathons, conferences and meetups in one toolkit. New work happens there: https://github.com/s1dd4rth/community-agent". Nothing else changes.

- [ ] **Step 1:** `npm test`, `npm run lint` and `npm run build` must pass. Then run `npm run demo` locally and walk the three tours: the pass, the day app, the crew app, ratings, the certificate PDF, the report. Note anything broken, fix it, and commit `"Demo: three tours"`.
- [ ] **Step 2: STOP and ask the owner** before deploying. Deploying the demo needs the owner's Vercel account and a project name. Offer:
  - the exact `vercel` commands, which set `DEMO_MODE=1` and no real secrets;
  - or a deploy from the Vercel dashboard linked to the public repo.
  
  Do not create accounts or enter credentials.
- [ ] **Step 3:** After the deploy, open the demo URL and check:
  - the demo admin token shown is `demo-admin-do-not-reuse`;
  - the mail provider is `console`;
  - a certificate link returns a PDF.
  
  Put the URL in the README and commit.
- [ ] **Step 4: STOP and ask the owner** before pushing `point-to-community-agent` to buildathon-agent and opening its PR. Show the README diff first.
- [ ] **Step 5: STOP.** Report the test count against Plan 2's figure, then:
  - the demo URL;
  - both PR links (community-agent `close-out`, buildathon-agent pointer), if the owner said yes.
  
  Do not merge either.
