# community-agent, Plan 1 of 3: Foundation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn buildathon-agent into community-agent: renamed, one copy running many events of any type, features switched per event, an `init` that gets an organiser from clone to a seeded demo, on-site registration plus CSV import, and guarded sends driven from a command line.

**Architecture:** Keep buildathon-agent's module style (plain ES modules in `lib/`, tagged-template SQL through `db()`, routes registered in `lib/http/routes/*`, React pages in `src/pages`). Replace the single `event` block with a top-level `events[]` list; each event carries a `type` preset and its own `modules`. Every event-specific table gains `event_slug`. A new `bin/community-agent.mjs` dispatches to `lib/cli/<command>.js`, each exporting `run(argv, io)` so tests can drive it without a terminal.

**Tech Stack:** Node 22, ES modules, Postgres (Neon serverless; PGlite in-process and file-backed), React + Vite, `node:test`, `node:util` `parseArgs`, `node:readline/promises`. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-15-community-agent-design.md` (approved 15 Dec 2026).

**Split of the spec into plans.** The spec covers three subsystems that each produce working software alone. This plan is the foundation. The other two are written when this one lands, against the code it produces:

- **Plan 2, conference day:** halls and sessions (config or CSV/Sessionize import), talk check-in from the pass app and the crew app, offline queue with server merge, never refusing a scan, auto check-out, ratings gated on check-in, speakers, volunteers and crew links with overrun nudge and "halls to check", missed-scan reports, new-build reload.
- **Plan 3, close-out and agent kit:** certificates by rule (talk counts, not minutes) as PDF without a headless browser, Google Developer badge emails, the Markdown post-event report with denominators, feedback for every event type, keyed on the pass (restores the spec's 'every event type' feedback, removed in Plan 1 by Ruling 11), `.claude/skills/` (set up, import, send, run the day, close out), `AGENTS.md` extended, public demo deployment, buildathon-agent README pointer.

## Global Constraints

- Node `>=22`, `"type": "module"`, MIT licence, no new runtime dependencies in this plan.
- Names after the clean break: package `community-agent`; config file `community.config.js` (example `community.config.example.js`); env `COMMUNITY_CONFIG` (path) and `COMMUNITY_CONFIG_JSON` (inline). No compatibility layer: the old names are not read anywhere.
- `npm test` needs no database server and no build (PGlite in-process is allowed, as today).
- Event types: `hackathon`, `conference`, `meetup`. A type is a preset that pre-ticks features; any mix is allowed.
- Every command that reaches people is a dry run unless given `--send`, and `--send` requires `--confirm <count>` equal to the count the dry run would print at that moment.
- A send is reported as sent only when the provider returned an id (existing `sendBatch` rule; do not weaken it).
- A disabled feature has no tables, no routes (404), no screens and no menu entries.
- No real attendee data in the repo, demo or tests. Fixtures use `example.org` addresses and invented names.
- Every count shown to a person carries its denominator ("312 of 401 registered checked in").
- Registrations carry `source` (`site` or the import source name) and `status` (`confirmed` default), so payments and a call for papers can be added later without reshaping (spec "Later" table).
- Mail providers stay `console` (default), `smtp`, `usesend`, `resend` (already present in `lib/mail/providers/resend.js`; keep and cover it in the README).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not run prettier.

## Review Focus

1. **Re-running `init` on a project that already has data** must not drop, rename or rewrite tables, and must keep hand edits to `community.config.js` (fields it does not ask about). Test in Task 7.
2. **The same ticket id in two events, or from two sources,** must make two registrations, and re-importing the same CSV must add none. Test in Task 9.
3. **Real exports are messy:** UTF-8 BOM, CRLF, quoted commas and newlines, blank trailing rows, header case and spacing differences. Test in Task 9.
4. **Count drift between dry run and send:** a registration arriving between them makes `--confirm` stale; the send must refuse and print the new count. Test in Task 10.
5. **A disabled feature's API called directly** must 404, never 500 from a missing table. Test in Task 5.

---

### Task 1: Create the community-agent repository from buildathon-agent

**Files:**
- Create: `/Users/siddarth/community-agent` as a git clone of `https://github.com/s1dd4rth/buildathon-agent` (history kept)
- Move in: `docs/superpowers/specs/2026-12-15-community-agent-design.md`, this plan

- [ ] **Step 1:** Move the existing `/Users/siddarth/community-agent/docs` aside (`mv docs /tmp/ca-docs`), clone buildathon-agent into `/Users/siddarth/community-agent`, move the two docs back under `docs/superpowers/`.
- [ ] **Step 2:** `git checkout -b foundation`; `npm install`; `npm test`. Expected: all suites pass. Record the passing count in the PR description as the baseline.
- [ ] **Step 3:** Commit the two docs: `git add docs/superpowers && git commit -m "Design and foundation plan for community-agent"`.
- [ ] **Step 4: STOP and ask the owner** before creating the public GitHub repo `s1dd4rth/community-agent` or pushing. Until then, `origin` stays pointed at buildathon-agent with pushes disabled: `git remote set-url --push origin no-push`.

### Task 2: Clean-break rename

**Files:**
- Rename: `hackathon.config.example.js` → `community.config.example.js`
- Modify: `lib/config.js`, `test/setup.mjs`, `package.json`, `.gitignore`, `.env.example`, `README.md`, `CONTRIBUTING.md`, `AGENTS.md`, `.github/workflows/test.yml`, `bin/sync-contacts.mjs`, `lib/checkin.js`, `lib/coach/providers/*.js`, `lib/http/routes/documents.js`, `docs/video/build.mjs`, every `test/*.test.mjs` that sets `HACKATHON_CONFIG*` (list from `grep -rln "HACKATHON\|hackathon.config" .`)
- Modify: `docs/MIGRATION.md` (add a "From buildathon-agent" section: the three renames)
- Test: `test/rename.test.mjs`

**Interfaces:**
- Produces: `readConfigModule(file = process.env.COMMUNITY_CONFIG || 'community.config.js')`, same for `loadConfig`, `loadMailConfig`, `loadSiteConfig`. `hackathonConfigured` is renamed `eventsConfigured` (Task 3 gives it meaning).

- [ ] **Step 1: Write the failing test** `test/rename.test.mjs`:

```js
test('no old names remain in shipped code or tests', () => {
  const out = execSync('git grep -nE "HACKATHON_CONFIG|hackathon\\.config" -- . ":!docs/MIGRATION.md" ":!docs/superpowers"', { encoding: 'utf8' }).trim()
  assert.equal(out, '')            // git grep exits 1 on no match: wrap in try/catch and treat status 1 as ''
})
test('package is community-agent with a bin', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.name, 'community-agent')
  assert.equal(pkg.bin['community-agent'], 'bin/community-agent.mjs')
  assert.match(pkg.repository.url, /s1dd4rth\/community-agent/)
})
test('missing config names the new file and variable', async () => {
  const { readConfigModule } = await import('../lib/config.js')
  delete process.env.COMMUNITY_CONFIG_JSON
  await assert.rejects(readConfigModule('nope.config.js'), /community\.config\.example\.js.*COMMUNITY_CONFIG_JSON/s)
})
```

- [ ] **Step 2:** `node --import ./test/setup.mjs --test test/rename.test.mjs` → FAIL.
- [ ] **Step 3:** Do the renames. `package.json`: `name`, `description` ("Run community events — meetups, conferences, hackathons — with an AI agent alongside you."), `keywords` add `conference`, `meetup`, `community`; `files` lists `community.config.example.js`; `bin` → `{ "community-agent": "bin/community-agent.mjs" }` (create a stub that prints usage; Task 7 fills it); repository/bugs/homepage URLs → `s1dd4rth/community-agent`. Error and comment text in `lib/config.js` say `community.config.js` / `COMMUNITY_CONFIG_JSON`.
- [ ] **Step 4:** `npm test` → all pass, including the baseline suites.
- [ ] **Step 5:** Commit `"Rename to community-agent: community.config.js, COMMUNITY_CONFIG_JSON, package and bin"`.

### Task 3: One config, many events, presets and the feature catalogue

**Files:**
- Create: `lib/features.js`, `lib/events.js`
- Modify: `lib/config.js` (validation), `community.config.example.js`, `lib/site.js` (read `config.events`), `lib/judging.js`, `lib/mentors.js`, `lib/ops.js`, `lib/scanning.js`, `lib/print.js`, `lib/coach/index.js`, `lib/http/routes/{demo,scan,judge}.js`, `bin/send-test.mjs` (every `config.event|tracks|rubric|awards|scanKinds|milestones|modules` read goes through `forEvent`)
- Test: `test/events.test.mjs`, update `test/config.test.mjs`

**Interfaces:**
- Produces (`lib/features.js`):
  - `FEATURES`: array of `{ id, label, types: Type[], needs?: featureId[], tables: string[] }`. Ids in this plan: `registration`, `import`, `checkin`, `feedback`, `teams`, `proposals`, `review`, `repos`, `judging`, `scanKinds`, `milestones`, `mentorNotes`, `coach`, `print`. (Plans 2 and 3 append their own.) `types` lists the presets that pre-tick it: `registration`, `checkin`, `feedback` → all three types; hackathon-only → `teams` … `print` except `coach` (pre-ticked nowhere).
  - `presetModules(type: Type): Record<featureId, boolean>`
  - `resolveModules(type, overrides = {}): Record<featureId, boolean>` — preset then overrides; throws `Error('modules.<id> needs <dep>')` when `needs` is unmet.
- Produces (`lib/events.js`):
  - `listEvents(config): Event[]` (validated, sorted by `start`)
  - `getEvent(config, slug): Event` — throws `Error('No event "<slug>". Events: a, b, c')`
  - `forEvent(config, slug): EventView` — `{ ...configWideDefaults, event, tracks, rubric, awards, scanKinds, milestones, modules }` so existing hackathon code reading `view.tracks` keeps working.
  - `enabledAnywhere(config, featureId): boolean`
- Event shape: `{ slug, type, title, start, end?, time?, timezone?, venue?, city?, album?, modules?, …prose fields today's site.events accept, …hackathon blocks (tracks, rubric, awards, scanKinds, milestones) }`. `timezone` defaults to config-wide `timezone`. `album` is an optional photos URL shown on the event page (the spec's "Later: gallery" slot). Top-level `event` and `site.events` are removed; `site` keeps the community block (name, tagline, url, organisers, subscribeUrl).

- [ ] **Step 1: Write failing tests** in `test/events.test.mjs`:
  - `a conference preset ticks registration, checkin and feedback and not judging` → `presetModules('conference')` has `judging: false`, `checkin: true`.
  - `overrides win over the preset` → `resolveModules('conference', { judging: true, teams: true })` has `judging: true`.
  - `a feature without its dependency is refused` → `resolveModules('meetup', { judging: true })` throws `/modules.judging needs teams/`.
  - `an unknown slug names the real ones` → `getEvent(cfg, 'x')` throws `/No event "x". Events: hack-27, meetup-apr/`.
  - `forEvent exposes the hackathon blocks of that event only` → two hackathon events with different `tracks`; each view returns its own.
  - `slugs must be unique and url-safe` → validation error names `events[1].slug`.
  - `hackathon blocks are required only when judging is on` → a meetup with no `rubric` validates; a hackathon with `judging: true` and no rubric fails naming `events[0].rubric`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Move the per-event checks in `lib/config.js` (`checkEvent`, `checkTracks`, `checkRubric`, `checkScanKinds`, `checkCoach`) to run per event with paths prefixed `events[i].`; config-wide checks: `site`, `mail`, `timezone`. Rewrite `community.config.example.js` as one community (keep the Riverside Makers prose) with three events: a past meetup, an upcoming conference `riverside-conf-27`, and the existing hackathon blocks moved into `build-for-good-27` (`type: 'hackathon'`). Replace each call site with `forEvent(config, slug)`; where the call site has no slug today (single-event routes), take it from the request (`?event=` or the body's `event`) and fall back to the only event of that type when there is exactly one, else 400 `{ error: 'event_required', events: [...] }`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `"Config: an events list with type presets and per-event modules"`.

### Task 4: Key every event-specific table by event

**Files:**
- Modify: `lib/schema.js`, `lib/teams.js`, `lib/registrations.js` (`importPending`, `proposedTeams`), `lib/proposals.js`, `lib/review.js`, `lib/judging.js`, `lib/scanning.js`, `lib/stations.js`, `lib/milestones.js`, `lib/mentors.js`, `lib/coach/index.js`, `lib/print.js`, `lib/ops.js`, `lib/feedback.js`, `lib/demo.js`
- Test: `test/event-isolation.test.mjs`

**Interfaces:**
- Consumes: `forEvent` (Task 3).
- Produces: every exported function in the modules above that reads or writes these tables takes `eventSlug` as a required named argument; omitted → `Error('eventSlug is required')`.
- Tables gaining `event_slug text not null default ''` plus an index leading with it: `teams`, `participants`, `team_events`, `proposals`, `reviews`, `repos`, `stations`, `scans`, `scan_rejects`, `presence_log`, `judges`, `scores`, `mentor_notes`, `coach_reviews`, `feedback`. (`registrations`, `checkins`, `checkin_desks` already have it.) Child tables reached only through `team_id` still get the column, so reports filter without joins.
- Uniques become per event: `teams (event_slug, code)`, `teams (event_slug, join_code)`, `participants (event_slug, code)`, `participants (event_slug, lower(email))`, `checkin_desks (event_slug, code)`. Drop the old single-column unique indexes by name in the same migration. `mail_optouts`, `page_views`, `topic_suggestions` and contacts stay shared.

- [ ] **Step 1: Write failing tests** in `test/event-isolation.test.mjs` (PGlite, two hackathon events `h1`, `h2`):
  - `the same team code can exist in two events`.
  - `a scan at h1 never shows in h2's presence or ops counts`.
  - `judging scores and normalisation are per event` → a judge scoring in `h1` does not change `h2` rankings.
  - `the same email can be a participant in both events`.
  - `a call without eventSlug throws` for `teams.create`, `scanning.recordScans`, `judging.submitScore`, `judging.leaderboard`.
  - `migration on a buildathon-era database keeps rows` → create the old tables without `event_slug`, insert a team, run `ensureSchema()` etc., expect the team present with `event_slug = ''`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement the columns, indexes and scoped queries; thread `eventSlug` through routes from the request as in Task 3.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `"Key every event-specific table by event_slug; uniques are per event"`.

### Task 5: Switched-off features leave no trace

**Files:**
- Modify: `lib/schema.js` (add `ensureForConfig(config)`), `lib/http/router.js`, every `lib/http/routes/*.js` that serves a feature, `lib/http/spa.js`, `src/App.jsx`, `src/pages/Ops.jsx`, `bin/setup.mjs`
- Create: `lib/http/routes/features.js`
- Test: `test/feature-gating.test.mjs`

**Interfaces:**
- Produces:
  - `route(method, path, handler, { feature } = {})` (and `get`/`post` pass the options through). `handle()` returns `json({ ok: false, error: 'not_found' }, 404)` when `feature` is set and `enabledAnywhere(config, feature)` is false, before calling the handler.
  - `ensureForConfig(config): Promise<string[]>` — creates the tables for the union of enabled features across events plus the always-on tables (`registrations`, `mail_optouts`, `page_views`, `topic_suggestions`, mail ledger, contacts); returns the table names created or present. Never drops.
  - `GET /api/features` → `{ events: [{ slug, type, title, modules }] }`; the SPA hides nav items and routes whose feature is off for the chosen event.

- [ ] **Step 1: Write failing tests:**
  - `a disabled feature's API 404s on a fresh database` → config with only a meetup; `GET /api/judge` → 404 `not_found`, no 500 (no judging tables exist).
  - `enabling it in any event turns the route on` → add a hackathon event with judging; same request no longer 404s on gating.
  - `ensureForConfig creates only what is enabled` → meetup-only config: result includes `registrations`, excludes `teams`, `scores`.
  - `/api/features lists each event's modules`.
  - `the SPA route table omits /judge when judging is off` (extend the existing `test/spa.test.mjs` pattern).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Tag each existing route with its feature id from `FEATURES`. `bin/setup.mjs` becomes a call to `ensureForConfig(await loadConfig())` printing the table list.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `"Features off means no tables, no routes and no menu entries"`.

### Task 6: "Try it on this laptop" keeps its data

**Files:**
- Create: `lib/db-pglite.js` (move `adapter(pg)` here from `lib/demo.js`)
- Modify: `lib/db.js`, `lib/demo.js`, `.gitignore` (add `.data/`), `.env.example`
- Test: `test/db-local.test.mjs`

**Interfaces:**
- Produces: `DATABASE_URL=pglite:<path>` (for example `pglite:./.data/community`) makes `db()` open a file-backed PGlite at that path through `adapter(pg)`; `postgres://` and `postgresql://` keep using Neon. `db()` stays synchronous for Neon; for PGlite add `await openDb()` called once at server and CLI start (`server.mjs`, `bin/community-agent.mjs`), after which `db()` returns the adapter. Demo mode keeps in-memory PGlite.

- [ ] **Step 1: Write failing tests:** `data written through a pglite: url survives reopening` (temp dir, write a registration, close, reopen, read it); `an unknown url scheme names the two that work`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `"Local mode: DATABASE_URL=pglite:<path> keeps data on this laptop"`.

### Task 7: The command line, `init` and `event add`

**Files:**
- Create: `bin/community-agent.mjs`, `lib/cli/index.js`, `lib/cli/init.js`, `lib/cli/event-add.js`, `lib/cli/write-config.js`, `lib/cli/io.js`
- Modify: `package.json` scripts (`setup`, `mail:test`, `key:check` call `community-agent setup|mail:test|key:check`; keep the npm script names)
- Test: `test/cli-init.test.mjs`

**Interfaces:**
- Produces:
  - `main(argv: string[], io = realIo): Promise<number>` in `lib/cli/index.js` — dispatches `init`, `event add`, `import`, `send`, `status`, `setup`, `mail:test`, `key:check`; unknown command prints usage, returns 2.
  - `io`: `{ ask(question, { choices?, default? }): Promise<string>, confirm(question, def): Promise<boolean>, out(line), err(line), cwd }`. Tests pass a scripted `io`.
  - `init` flags (all optional; anything missing is asked; `--yes` takes defaults and never asks, for agents): `--type`, `--community`, `--slug`, `--title`, `--start`, `--end`, `--timezone`, `--venue`, `--features a,b,-c`, `--where local|neon`, `--database-url`.
  - `writeConfig(config, path)`: writes `export default ` + JSON with 2-space indent + `\n`. When the file exists, `init` loads it, merges only the answered fields and the new event, and keeps everything else as it was.
  - `.env` writing: adds missing keys only (`DATABASE_URL`, `ADMIN_TOKEN`, `BADGE_SECRET`, `UNSUBSCRIBE_SECRET`, `MAIL_PROVIDER=console`), generating secrets with `crypto.randomBytes(24).toString('base64url')`; never overwrites a key already present.
  - `--where local` sets `DATABASE_URL=pglite:./.data/community`; `--where neon` asks for the URL, runs `select 1`, and on failure prints the error and the Neon sign-up steps and returns 1 without writing it. No account is created anywhere.
  - After writing: `ensureForConfig`, then prints the next steps (`npm run dev`, the URLs for the event's pages, and `npm run demo` for the seeded demo).
  - `event add`: same questions minus community and where; appends to `events`; refuses a duplicate slug.
- Exact first prompt text: `What are you running?` with choices `Conference`, `Hackathon`, `Meetup series`.

- [ ] **Step 1: Write failing tests** (temp dir as `cwd`, scripted `io`):
  - `init --yes --type conference writes a config that validates and an .env with secrets`.
  - `features default from the preset and --features adjusts them` → `--features -feedback,import` ends with `feedback: false`, `import: true`.
  - `re-running init keeps hand edits and data` → edit `site.tagline` in the file and insert a registration; run `init --yes --type meetup --slug meetup-may`; tagline unchanged, registration still there, new event appended. (Review Focus 1.)
  - `.env keys that exist are never overwritten`.
  - `event add refuses a slug that exists` → exit 1, message names the slug.
  - `a bad --database-url is not written` (inject a failing connector through `io`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with `node:util` `parseArgs` and `node:readline/promises`.
- [ ] **Step 4:** `npm test` → pass. Then by hand in a scratch copy: `npx community-agent init` answering the prompts, `npm run dev`, open the event page. Time it from clone; record the minutes in the PR (target under 15 for the demo).
- [ ] **Step 5:** Commit `"community-agent init and event add"`.

### Task 8: On-site registration catches address typos; records source and status

**Files:**
- Create: `lib/email-check.js`
- Modify: `lib/schema.js` (registrations: `source text not null default 'site'`, `status text not null default 'confirmed'`), `lib/registrations.js` (`record` takes `source`, `status`), `lib/http/routes/roster.js` (`POST /api/register`), `src/pages/Register.jsx`
- Test: `test/email-check.test.mjs`, extend `test/register-form.test.mjs`

**Interfaces:**
- Produces: `checkEmail(address: string): { ok: boolean, suggestion?: string, reason?: 'syntax' | 'typo' }`. Typo rules: TLDs `.con .cmo .comm .om .co.in.` → `.com` / `.co.in`; domains `gmial.com gmai.com gamil.com gnail.com gmail.co` → `gmail.com`; `yahooo.com yaho.com` → `yahoo.com`; `hotmial.com` → `hotmail.com`; `outlok.com` → `outlook.com`.
- `POST /api/register` returns `422 { ok: false, error: 'email_typo', suggestion }` for a typo unless the body has `confirmEmail: true`; the form shows "Did you mean …?" with buttons to use the suggestion or keep what was typed.

- [ ] **Step 1: Write failing tests:** `name@gmail.con suggests name@gmail.com`; `a valid address passes untouched`; `register refuses a typo once and accepts it when confirmed`; `a registration from the form has source site and status confirmed`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `"Registration: catch address typos at sign-up; record source and status"`.

### Task 9: `community-agent import`

**Files:**
- Create: `lib/csv.js`, `lib/import.js`, `lib/cli/import.js`, `docs/import-mappings/{ticket9,konfhub,luma,eventbrite,razorpay}.json`
- Test: `test/import.test.mjs`, `test/fixtures/import/*.csv` (invented rows only)

**Interfaces:**
- Produces:
  - `parseCsv(text: string): Record<string, string>[]` — RFC 4180: quoted fields with commas, quotes and newlines; strips a UTF-8 BOM; accepts CRLF; skips rows whose cells are all empty; header keys trimmed.
  - Mapping file: `{ "source": "ticket9", "columns": { "email": "Email", "name": "Name", "ticketId": "Receipt" } }`; column lookup is case- and space-insensitive. Optional `"keep": ["Ticket Type", …]` copies those columns into `payload`.
  - `planImport({ eventSlug, rows, mapping }): Promise<{ add: Row[], already: number, invalid: { row: number, reason }[], typos: { row: number, email, suggestion }[] }>` — key `externalId = "<source>:<eventSlug>:<ticketId>"`, with `-2`, `-3` … suffixes for repeated ticket ids in file order; `already` counts externalIds present in `registrations`.
  - `applyImport(plan): Promise<{ added: number }>` — inserts with `on conflict (external_id) do nothing`, `source = mapping.source`, `status = 'confirmed'`.
  - CLI: `community-agent import --event <slug> --csv <file> --map <ticket9|…|path.json> [--commit]`. Without `--commit` prints the plan counts and the first 5 invalid/typo rows by row number (no names or emails beyond the flagged address). With `--commit` applies and prints `Added N. Already imported M. Skipped K invalid.` Requires the `import` feature on for that event.

- [ ] **Step 1: Write failing tests:**
  - `BOM, CRLF, quoted commas and newlines, blank trailing rows parse` (Review Focus 3).
  - `headers match regardless of case and spacing` (`" email "` matches `Email`).
  - `repeated ticket ids get -2 and -3 suffixes`.
  - `re-importing the same file adds nothing` and `the same ticket id in two events makes two registrations` and `two sources with the same id make two registrations` (Review Focus 2).
  - `typos are flagged, not fixed` → `.con` row appears in `typos` and is still added as typed.
  - `import refuses an event without the import feature`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Write the five mapping files from each tool's documented export headers; mark any header not confirmed from a real export with `"_unverified": true` in the file and say so in the README.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `"community-agent import: ticketing CSV with column mapping, idempotent"`.

### Task 10: `community-agent send`, guarded

**Files:**
- Create: `lib/segments.js`, `lib/cli/send.js`, `templates/README.md`
- Modify: `templates/*.txt` gain a front-matter `subject:` line
- Test: `test/cli-send.test.mjs`

**Interfaces:**
- Consumes: `sendBatch(messages, { dryRun })` from `lib/mail/index.js` (unchanged), `checkEmail`.
- Produces:
  - `segment(eventSlug, name): Promise<{ email, name, registrationId }[]>` for `registered`, `checked-in`, `not-checked-in`; distinct by lower(email).
  - Template file: first line `subject: …`, blank line, body with `{{first_name}}`, `{{event_title}}`, `{{pass_url}}`, `{{unsubscribe_url}}`. Unknown placeholder → error naming it before anything is sent.
  - CLI: `community-agent send --event <slug> --template <name> --to <segment> [--test <address>] [--send --confirm <N>]`.
    - Dry run prints: `<N> will get "<subject>" (<S> already sent, <O> opted out, of <T> in <segment>).` and writes one full rendered message to `.data/previews/<event>-<template>.txt`, printing the path.
    - `--test` sends one copy to that address only, subject prefixed `[TEST] `, not recorded in the ledger.
    - `--send` without `--confirm`, or with a `--confirm` that differs from the count recomputed at send time → exit 1, `--confirm must be <N>, the number right now.`
    - Ledger key: `once: { kind: "<event>:<template>", key: lower(email) }`.
    - After sending prints `Sent X of N. Failed F.` using the counts `sendBatch` returns; never prints "sent" for a message without a provider id.

- [ ] **Step 1: Write failing tests** (PGlite, console provider):
  - `a dry run sends nothing and writes one preview`.
  - `--send without --confirm refuses`.
  - `a registration arriving after the dry run makes the old confirm stale` → dry run says 3, add a registration, `--send --confirm 3` exits 1 naming 4 (Review Focus 4).
  - `a second send skips everyone already sent`.
  - `opted-out addresses are counted and not sent`.
  - `an unknown placeholder fails before sending`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `"community-agent send: dry run, test copy, and --send --confirm <count>"`.

### Task 11: `community-agent status`

**Files:**
- Create: `lib/cli/status.js`
- Test: `test/cli-status.test.mjs`

**Interfaces:**
- Produces: `community-agent status [--event <slug>] [--json]`. Per event: type, dates, enabled features, `Registered R (site A, imported B)`, `Checked in C of R`, per ledger kind `Sent S of R`, and for hackathons `Teams T, proposals P of T`. `--json` prints the same as an object. With no `--event`, all events, upcoming first.

- [ ] **Step 1: Write failing tests:** `every count has its denominator` (regex `/Checked in \d+ of \d+/`); `--json matches the text figures`; `an event with nothing yet prints zeros, not blanks`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `"community-agent status: per-event figures with denominators"`.

### Task 12: Seeded demo for every event type, README and AGENTS.md

**Files:**
- Modify: `lib/demo.js` (seed per event in the config: meetup and conference get registrations and door check-ins; hackathon keeps today's seed under its slug), `package.json` (`"demo": "DEMO_MODE=1 node server.mjs"`), `README.md`, `AGENTS.md`, `docs/MIGRATION.md`
- Test: extend `test/flow.test.mjs` or add `test/demo.test.mjs`

- [ ] **Step 1: Write failing tests:** `the demo seeds every event in the example config` (each slug has registrations; the hackathon has teams); `demo names and addresses are invented` (every seeded email ends `@example.org`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement the seed. README: the quick start from the spec ("How the organiser uses it"), the feature table limited to what this plan ships, mail providers including Resend, local vs Neon, the import mappings and their `_unverified` status. AGENTS.md: rename, the command list, and the rule that every people-reaching command is dry run first and `--send --confirm <N>` only after a human has seen the count, subject and one full message.
- [ ] **Step 4:** `npm test` and `npm run lint` → pass. `npm run build` → succeeds.
- [ ] **Step 5:** Commit `"Seeded demo for every event type; README and AGENTS.md for community-agent"`.
- [ ] **Step 6: STOP.** Report the test count against the Task 1 baseline and the timed clone-to-demo minutes. Ask the owner whether to create `s1dd4rth/community-agent` on GitHub and push `foundation` as a PR. Do not merge.
