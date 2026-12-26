# community-agent, Plan 2 of 3: Conference day — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A conference organiser can run the day: an agenda of halls and sessions, attendees checking in and out of talks from their pass on a phone (offline-safe), ratings for talks they attended, speakers and volunteers on file and emailable, a crew app for hall managers and organisers, and missed-scan reports.

**Architecture:** Same module style as Plan 1 (`lib/*.js` with tagged-template SQL, routes in `lib/http/routes/*`, React screens in `src/pages`, CLI commands in `lib/cli/*`). The agenda lives in two tables, filled from config, a CSV or a Sessionize export by one idempotent command. Talk scans are stored raw and never refused; which session a scan belongs to and when an unclosed check-in ends are computed by one pure module (`lib/day.js`) that the server, the phone and Plan 3's certificates and report all share.

**Tech Stack:** Node 22, ES modules, Postgres (Neon; PGlite in tests and the demo), React + Vite, `node:test`, `jsqr` (already a dependency) for the phone's camera. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-15-community-agent-design.md`, sections "Conference (new, from DevFest)", "Decisions on the data model" (talk check-in follows DevFest), "What DevFest taught that must be designed in", and the "Later" table.

**Base:** branch `conference-day` from `foundation` (PR #1). If PR #1 has merged, branch from `main` instead. The PR targets whichever it was branched from.

## Global Constraints

- Everything in Plan 1's Global Constraints still holds (names, dry run then `--send --confirm <count>`, provider id or it is not sent, a disabled feature has no tables, routes, screens or menu entries, no real attendee data, every count with its denominator, `source` and `status` on records).
- New feature ids, appended to `FEATURES` in `lib/features.js`, all pre-ticked for `conference` only:
  - `agenda` (no needs; tables `halls`, `sessions`)
  - `talkCheckin` (needs `agenda`; needsAny `registration`, `import`; tables `talk_scans`, `session_live`)
  - `ratings` (needs `talkCheckin`; table `talk_ratings`)
  - `missedScans` (needs `talkCheckin`; table `missed_scans`)
  - `speakers` (needs `agenda`; table `speakers`)
  - `crew` (needs `agenda`; tables `volunteers`, `crew_links`, `crew_log`)
- Every new table carries `event_slug text not null` and per-event uniques, created by an `ensure…Schema()` registered in `STEPS` in `lib/schema.js`.
- **Never refuse a scan.** A scan with a valid pass and a valid hall code is stored whatever the time. The reply says `early`, `late`, `between` or `ok`, never an error.
- **Count talks, not minutes.** Attendance is "checked in to the talk". Minutes are reported but never gate anything.
- Times in config and CSVs are wall-clock in the event's `timezone`. Stored instants are `timestamptz`. Phone clocks are trusted only up to 2 minutes in the future (`CLOCK_SLACK_MS = 120000`).
- Speakers and sessions carry `source` (`config`, `csv`, `sessionize`) and `status` (`confirmed` default), so a call for papers can be added later without reshaping (spec "Later" table).
- No poll or announcement code, but the day app has one empty `extras` slot per event (spec "Later": live polls and announcements share it).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not run prettier.

## Review Focus

1. **A phone offline for an hour, then syncing 40 queued scans twice** (the retry after a timeout) must store each scan once and reply with the server's full list, so a phone that cleared its storage gets its history back. Test in Task 5.
2. **A session that overruns** (hall manager pressed Start late, End never) must not mark the next session's check-ins as `late` for the overrun one, and an unclosed check-in must close at the attendee's next check-in elsewhere, or at the session's real end, capped at 90 minutes past its slot. Test in Task 3.
3. **Crew scanning in the wrong mode** (DevFest: 2 check-ins, 259 check-outs at one session) — a hall crew screen in OUT mode when the session has not started must say so in words before recording, and the mode is shown as a full-width coloured band. Test in Task 7 (the server's `warning` field) and by a render test of the band.
4. **A Sessionize export with a speaker on two sessions, a co-presented session, and a room renamed between two imports** must make one speaker, two speaker links and keep session ids stable (keyed on the Sessionize id, not the title). Test in Task 2.
5. **A rating sent in the same batch as the check-in it depends on**, or before it (queue order on the phone is not guaranteed), must be accepted. Test in Task 6.

---

### Task 1: The agenda — features, tables and config

**Files:**
- Modify: `lib/features.js` (the six features above), `lib/schema.js` (`ensureAgendaSchema`, `ensureTalkSchema`, `ensureRatingsSchema`, `ensureMissedSchema`, `ensureSpeakersSchema`, `ensureCrewSchema`, each in `STEPS`), `lib/config.js` (validate `events[i].agenda`), `lib/screens.js`, `community.config.example.js` (`riverside-conf-27` gets two halls and six sessions, invented speakers)
- Create: `lib/agenda.js`
- Test: `test/agenda.test.mjs`, extend `test/events.test.mjs`, `test/schema.test.mjs`

**Interfaces:**
- Produces (tables):
  - `halls (id bigint identity pk, event_slug, key text, name text, place text, position int)`, unique `(event_slug, key)`.
  - `sessions (id bigint identity pk, event_slug, key text, hall_key text, starts_at timestamptz, ends_at timestamptz, title text, kind text default 'talk', countable boolean default true, source text default 'config', status text default 'confirmed', external_id text)`, unique `(event_slug, key)`. `kind` is `talk`, `keynote`, `workshop`, `break`; a `break` is never countable. `countable: false` marks a practice or warm-up session (DevFest's welcome).
- Produces (config): `events[i].agenda = { halls: [{ key, name, place? }], sessions: [{ key?, hall, date?, start: 'HH:MM', end: 'HH:MM', title, kind?, countable?, speakers?: string[] }] }`. `date` defaults to the event's `start`; `key` defaults to `<hall>-<YYYYMMDD>-<HHMM>`. `speakers` are speaker keys (Task 2).
- Produces (`lib/agenda.js`):
  - `zonedInstant(date: 'YYYY-MM-DD', hhmm: 'HH:MM', timeZone: string): Date` (Intl offset lookup, correct across DST)
  - `agendaFromConfig(event): { halls, sessions }`, normalised rows ready to upsert
  - `upsertAgenda(eventSlug, { halls, sessions }, { source }): Promise<{ added: number, updated: number, unchanged: number, removed: string[] }>`. It never deletes: a session missing from the new input is set to `status = 'withdrawn'` and named in `removed`.
  - `listAgenda(eventSlug): Promise<{ halls: Hall[], sessions: Session[] }>` (confirmed only, by `starts_at`)

- [ ] **Step 1: Write failing tests** in `test/agenda.test.mjs`:
  - `zonedInstant('2027-03-14', '09:30', 'Asia/Kolkata')` is `2027-03-14T04:00:00.000Z`; `zonedInstant('2027-03-28', '02:30', 'Europe/London')` (spring-forward gap) resolves forward to `01:30Z`, not 00:30Z.
  - `a session key defaults to hall-date-time` → `main-20270314-0930`.
  - `config validation names the bad field` → a session with `hall: 'nope'` fails `/events\[1\]\.agenda\.sessions\[2\]\.hall: no hall "nope"/`; `end` before `start` fails naming `.end`.
  - `upsert is idempotent` → twice gives `{ added: 6 }` then `{ unchanged: 6 }`.
  - `a session dropped from the input is withdrawn, not deleted` → `removed: ['main-20270314-1500']`, the row is still there with `status = 'withdrawn'`.
  - `a break is never countable` → `kind: 'break', countable: true` validates as `countable: false` with a warning line.
  - `schema follows the features` → a meetup-only config creates no `halls`; `agenda: true` creates `halls` and `sessions` only.
  - `init offers the conference features pre-ticked` → `init --yes` with type `conference` writes `modules` (or relies on the preset) so that `resolveModules` gives `agenda`, `talkCheckin`, `ratings`, `missedScans`, `speakers`, `crew` all true, and a meetup gives all six false (extend `test/cli-init.test.mjs`).
- [ ] **Step 2:** `node --import ./test/setup.mjs --test test/agenda.test.mjs` → FAIL.
- [ ] **Step 3:** Implement. `community-agent setup` calls `upsertAgenda(slug, agendaFromConfig(event), { source: 'config' })` for each event with `agenda` on and an `agenda` block, and prints the result line per event (`riverside-conf-27: 6 sessions (6 added)`).
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `"Agenda: halls and sessions per event, from config"`.

### Task 2: Importing the agenda and speakers (CSV and Sessionize)

**Files:**
- Create: `lib/speakers.js`, `lib/cli/agenda.js`, `docs/import-mappings/agenda-csv.md`
- Modify: `lib/cli/index.js` (`agenda import`), `lib/schema.js` (`speakers`, `session_speakers`)
- Test: `test/agenda-import.test.mjs`, fixtures `test/fixtures/agenda/sessionize-all.json` and `test/fixtures/agenda/agenda.csv` (invented people, `example.org`)

**Interfaces:**
- Produces (tables): `speakers (id identity pk, event_slug, key, name, email, tagline, bio, photo_url, source, status default 'confirmed', external_id)`, unique `(event_slug, key)`. `session_speakers (event_slug, session_key, speaker_key)` with primary key on all three.
- Produces (`lib/speakers.js`): `upsertSpeakers(eventSlug, rows, { source })` (same return shape and never-delete rule as `upsertAgenda`), `listSpeakers(eventSlug)`, `linkSpeakers(eventSlug, sessionKey, speakerKeys)`.
- Produces (CLI): `community-agent agenda import --event <slug> --from <config|csv|sessionize> [--file <path>] [--commit]`. A dry run by default: it prints added, updated, unchanged and withdrawn per table, and writes nothing.
- Sessionize: the JSON from `https://sessionize.com/api/v2/<id>/view/All` (`sessions[]`, `speakers[]`, `rooms[]`). Keys: hall = `room-<roomId>`, session = `sz-<sessionId>`, speaker = `sz-<speakerId>`. Times come from `startsAt`/`endsAt`, which Sessionize gives in the event's local time without an offset, so they are read with the event's `timezone`. `isServiceSession` becomes `kind: 'break'`. The room name updates the hall's `name`; the key stays.
- CSV columns (header names matched case- and space-insensitively): `hall, date, start, end, title, kind, speakers, speaker_emails`. Speakers are separated by `;`, and a speaker's key is a slug of their name.

- [ ] **Step 1: Write failing tests:**
  - `sessionize import makes one speaker for two sessions` → speaker `sz-…` once; `session_speakers` has two rows.
  - `a co-presented session links both speakers`.
  - `a renamed room keeps its key` → importing a second fixture with the room renamed updates `halls.name` and leaves `hall_key` on sessions unchanged.
  - `the dry run writes nothing` → table counts unchanged after a run without `--commit`; the output contains `would add 6 sessions`.
  - `CSV with BOM, CRLF and "Hall A" vs "hall a"` → one hall.
  - `an email that fails checkEmail is reported, not imported` → `speaker_emails` with `x@gmail.con` gives a warning line naming row 4, and the speaker is stored without an email.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement, reusing `parseCsv` from `lib/csv.js` and `checkEmail` from `lib/email-check.js`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `"agenda import: config, CSV and Sessionize, with speakers"`.

### Task 3: The day's arithmetic (`lib/day.js`)

Pure functions with no database. The phone imports this module through Vite, so it must not import `node:*`.

**Files:**
- Create: `lib/day.js`
- Test: `test/day.test.mjs`

**Interfaces:**
- Produces:
  - `IN_OPENS_BEFORE_MIN = 20`, `OUT_CLOSES_AFTER_MIN = 30`, `OVERRUN_MAX_MIN = 90`, `NUDGE_AFTER_MIN = 5`
  - `bounds(session, live?): { start: number, end: number }` (epoch ms): `live.started_at` or the scheduled start; `live.ended_at`, else, when started, the scheduled end plus `OVERRUN_MAX_MIN`; always capped at the scheduled end plus `OVERRUN_MAX_MIN`.
  - `sessionAt(sessions, liveMap, hallKey, at: number): { session: Session|null, note: 'ok'|'early'|'late'|'between' }`. The session in that hall whose window holds `at`. If none, the next one when `at` is within `IN_OPENS_BEFORE_MIN` of its start (`early`), the previous one when `at` is within `OUT_CLOSES_AFTER_MIN` of its end (`late`), else the nearer of the two with `between`. Null only for a hall with no sessions.
  - `attendance(scans, sessions, liveMap): Record<sessionKey, { in: number, out: number, closedBy: 'scan'|'next-in'|'end' }>`. `scans` are `{ session_key, action, at }` for one person. For each session with an `in`: `out` is the first `out` scan after the first `in`, else the next `in` to another session (`next-in`), else the session's `bounds().end` (`end`).
  - `talksAttended(attendance, sessions): string[]`: the countable session keys with an `in`.
  - `overrunning(session, live, now): boolean`: started, not ended, `now > scheduled end + NUDGE_AFTER_MIN`.
  - `hallsToCheck(halls, sessions, liveMap, now): { hall, session, reason: 'not-started'|'overrunning'|'not-ended' }[]`, where:
    - `not-started` means more than `NUDGE_AFTER_MIN` past the scheduled start and never started;
    - `not-ended` means the next session in the hall has started but this one was never ended.

- [ ] **Step 1: Write failing tests**, with a fixed agenda of two halls and five sessions and `now` passed in, never read from the clock:
  - `a scan 10 minutes before a talk is early and belongs to it`.
  - `a scan in the gap between two talks is between and goes to the nearer`.
  - `an overrun: talk A started on time, never ended, talk B in the other hall` → a scan in A's hall 40 minutes past A's slot is `ok` for A; at 95 minutes past, it is `late` for A, capped.
  - `a missing check-out closes at the next check-in elsewhere` → `closedBy: 'next-in'`.
  - `a missing check-out with nothing after closes at the talk's end` → `closedBy: 'end'`, `out` equals `bounds().end`.
  - `a warm-up is not counted` → `talksAttended` leaves out `countable: false` sessions.
  - `halls to check names a hall whose talk never started`.
  - `the module has no node: imports` → read the file text and assert it does not match `/from ['"]node:/`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `"day.js: which talk a scan belongs to, and when an open check-in closes"`.

### Task 4: Hall codes and the talk-scan store

**Files:**
- Create: `lib/talks.js`
- Modify: `lib/schema.js` (`talk_scans`, `session_live`)
- Test: `test/talks.test.mjs`

**Interfaces:**
- Produces (tables):
  - `talk_scans (id text pk, event_slug, registration_id bigint references registrations(id), hall_key, session_key text null, action text check in ('in','out'), scanned_at timestamptz, received_at timestamptz default now(), via text check in ('pass','crew','report'), note text)`. The `id` is the client's own scan id (`/^[\w-]{8,64}$/`). Indexed on `(event_slug, registration_id)` and `(event_slug, session_key, action)`.
  - `session_live (event_slug, session_key, started_at, ended_at, updated_by, updated_at)`, primary key `(event_slug, session_key)`.
- Produces (`lib/talks.js`):
  - `hallCode(eventSlug, hallKey, action): string`. It returns `CA1.<event>.<hall>.<in|out>.<sig>`, where `sig` is `signScoped('hall', …)` from `lib/badges.js`, cut to 10 hex characters.
  - `readHallCode(raw): { eventSlug, hallKey, action } | null`. It also accepts a URL carrying the code as `?h=`, so a poster QR can open the day app on a phone that does not have it open.
  - `recordScans(registration, items, { via }): Promise<{ stored: string[], results: { id, session_key, note }[] }>`. Items are `{ id, code?|hall_key+action, at }`. A malformed item is acknowledged and dropped, so it cannot block a queue. A time more than `CLOCK_SLACK_MS` in the future is clamped to now and given the note `clock`. No more than 400 scans are kept per registration per event (`MAX_SCANS_PER_PASS`).
  - `scansFor(registrationId, eventSlug): Promise<Scan[]>`
  - `setLive(eventSlug, sessionKey, { start?|end? }, by): Promise<Live>`, `liveMap(eventSlug)`

- [ ] **Step 1: Write failing tests:**
  - `a hall code round-trips and a tampered one is null`.
  - `a code for another event is refused at the store` → the scan is acknowledged, not stored, with `note: 'wrong_event'`.
  - `the same scan id twice stores once`.
  - `a scan an hour before the agenda starts is stored, not refused` → `note: 'early'`, `session_key` is the first session.
  - `a future time is clamped` → `scanned_at` is within 1 second of now, `note: 'clock'`.
  - `the 401st scan for one pass is dropped and acknowledged`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement, resolving `session_key` and `note` with `sessionAt` from Task 3 and `liveMap`. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `"Talk scans: signed hall codes, stored raw, never refused"`.

### Task 5: The day app — sync endpoint, offline queue, history merge

**Files:**
- Create: `lib/http/routes/day.js`, `src/pages/Day.jsx`, `src/lib/dayQueue.js`
- Modify: `lib/screens.js` (`'/day': 'talkCheckin'`), `lib/http/render.js` (`passPage` gets a "Talks and ratings" link to `/day?r=&s=` when the event has `talkCheckin`), `src/App.jsx`
- Test: `test/day-sync.test.mjs`, `test/day-queue.test.mjs` (the queue's pure functions, with a stub `localStorage`)

**Interfaces:**
- Auth: `Authorization: Bearer <registrationId>.<passSig>`, checked with `passValid` from `lib/checkin.js`. The event is the registration's own. The feature is gated per event: a registration whose event has `talkCheckin` off gets 404.
- `GET /api/day`: `{ event: { slug, title, timezone }, halls, sessions, speakers (name only), live, me: { name }, scans, ratings, extras: [] }`.
- `POST /api/day/sync` body `{ scans: [], ratings: [], missed: [] }` (max 200 each): `{ stored: { scans: id[], ratings: sessionKey[], missed: id[] }, results: [...], scans: <server's full list>, ratings: <server's>, live, build }`. Ratings and missed reports are handled by Tasks 6 and 8; until then they are acknowledged and dropped.
- `src/lib/dayQueue.js`, with localStorage keys prefixed `ca_day_<event>_`:
  - `enqueue(item)`
  - `pending()`
  - `acknowledge(stored)`
  - `merge(local, server): Scan[]`, a union by id, sorted by time.

  The app syncs on load, after each scan, and every 60 seconds while visible.
- `Day.jsx`:
  - It shows the agenda by hall with each talk's state (upcoming, live, ended) and the person's own check-ins.
  - It has a big "Scan the hall code" button that uses the camera (`useQrCamera`), and the scan result is shown in words ("Checked in to *Title* — 10 minutes early").
  - Without a camera, the person picks the hall and the in/out button manually.
  - It shows a pending count while offline.
  - It renders `extras`, which is empty for now.

- [ ] **Step 1: Write failing tests:**
  - `sync twice with the same 40 scans stores 40` → the second reply's `stored.scans` lists all 40 again (acknowledged) and the table holds 40.
  - `a phone with empty storage gets its history back` → sync with `{ scans: [] }` returns all earlier scans.
  - `a bad pass signature is 401, a pass for a meetup without talkCheckin is 404`.
  - `merge keeps local scans the server has not seen and adds server scans the phone lost`.
  - `the pass page links to the day app only for a talkCheckin event`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` and `npm run build` → PASS.
- [ ] **Step 5:** Commit `"Day app: talk check-in from the pass, offline queue, history merge"`.

### Task 6: Ratings, gated on check-in

**Files:**
- Create: `lib/ratings.js`
- Modify: `lib/schema.js` (`talk_ratings`), `lib/http/routes/day.js`, `src/pages/Day.jsx` (a rating sheet after check-out, or on any talk the person checked in to)
- Test: `test/ratings.test.mjs`

**Interfaces:**
- Table: `talk_ratings (event_slug, registration_id, session_key, stars int check 1..5, tags text[], comment text, rated_at timestamptz, received_at)`, primary key `(event_slug, registration_id, session_key)`. A later `rated_at` replaces an earlier one.
- Tags come from config `events[i].ratingTags`, which defaults to `['Clear', 'Good demo', 'Learned something', 'Too fast', 'Too basic', 'Too advanced']`. Tags outside the list are dropped. Comments are trimmed and cut to 600 characters.
- `recordRatings(registration, items)`: it handles the batch's scans first (the route calls `recordScans` before `recordRatings`). A rating for a talk the person has no `in` scan for is acknowledged and not stored, with `note: 'not_checked_in'`.
- `summary(eventSlug): { session_key, title, ratings, checked_in, mean, tags: Record<tag, n> }[]`. `checked_in` is the denominator: distinct registrations with an `in` scan to that session.

- [ ] **Step 1: Write failing tests:**
  - `a rating in the same batch as its check-in is stored`.
  - `a rating before the check-in, in a later batch, is refused then accepted after the check-in syncs` → first sync `note: 'not_checked_in'`; the phone keeps it queued (the test asserts `stored.ratings` excludes it, so the queue does not drop it); a second sync with the `in` stores it.
  - `an older rating does not replace a newer one`.
  - `summary carries its denominator` → `{ ratings: 2, checked_in: 3 }`.
  - `an unknown tag is dropped, a 7-star rating is refused`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"Talk ratings: stars, tags and a comment, only from people who checked in"`.

### Task 7: Crew links, the crew app, overrun nudge and halls to check

**Files:**
- Create: `lib/crew.js`, `lib/http/routes/crew.js`, `src/pages/Crew.jsx`, `lib/cli/crew.js`
- Modify: `lib/schema.js` (`crew_links`, `crew_log`), `lib/screens.js` (`'/crew': 'crew'`), `lib/cli/index.js`
- Test: `test/crew.test.mjs`

**Interfaces:**
- Tables:
  - `crew_links (id text pk, event_slug, role text check in ('hall','control'), scope text, label, created_at, revoked_at)`. `scope` is a hall key, or `all` for `control`.
  - `crew_log (id identity pk, event_slug, link_id, action, detail jsonb, at)`. Every crew write is logged.
- Link: `/crew?t=<id>.<sig>`, with the signature from `signScoped('crew', id)`. A revoked or unknown link gets 401.
- CLI: `community-agent crew add --event <slug> --role hall --hall <key> --label "Hall A manager"` prints the link. `crew list` and `crew revoke <id>`. These print links only to the terminal and send nothing.
- API (Bearer `<id>.<sig>`):
  - `GET /api/crew` returns `{ role, scope, label, event, halls, sessions, live, counts }`. `counts` per session is `{ in, out, registered }`, where `registered` is the event's confirmed registrations, the denominator.
  - `POST /api/crew/live { session, action: 'start'|'end' }` is for the hall role, scoped to its hall.
  - `POST /api/crew/scan { pass: <pass URL or r.s>, action: 'in'|'out', id, at }` records a scan with `via: 'crew'` for the hall's current session. Its reply carries `warning` when:
    - the action is `out` and the hall's session has not started (`"This talk has not started. Did you mean IN?"`);
    - the action is `in` and the session ended more than 10 minutes ago.
    The scan is stored either way.
  - `GET /api/crew/check` is for the control role and returns `hallsToCheck(...)`.
- `Crew.jsx`:
  - The hall role sees the session in progress, big Start and End buttons, and a full-width IN or OUT band (green or amber, with the word in 48px type), with OUT never the default.
  - A banner "Running N minutes over. End it?" appears when `overrunning()` is true.
  - The control role sees the halls-to-check list, refreshed every 30 seconds.

- [ ] **Step 1: Write failing tests:**
  - `a hall link cannot start another hall's session` → 403.
  - `a revoked link is 401`.
  - `crew OUT before the talk starts warns and still records`.
  - `every crew write is logged`.
  - `control sees a hall whose talk is 6 minutes late to start`.
  - `counts carry the registered denominator`.
  - `the crew app defaults to IN` → render `Crew.jsx`'s mode band helper (exported pure function `modeBand(mode)`) and assert `modeBand(undefined).mode === 'in'`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS; `npm run build` passes.
- [ ] **Step 5:** Commit `"Crew app: hall managers start and end talks, scan as a fallback, organisers see halls to check"`.

### Task 8: Missed-scan reports

**Files:**
- Create: `lib/missed.js`, `lib/cli/missed.js`
- Modify: `lib/schema.js` (`missed_scans`), `lib/http/routes/day.js` (sync accepts `missed`), `lib/http/routes/crew.js` (control role: list and decide), `src/pages/Day.jsx` (a "Missed a scan?" form per talk), `src/pages/Crew.jsx`
- Test: `test/missed.test.mjs`

**Interfaces:**
- Table: `missed_scans (id text pk, event_slug, registration_id, session_key, action, note text, reported_at, decided_at, decided_by, decision text check in ('accepted','declined'))`.
- `report(registration, items)`: each item is `{ id, session, action, note }`, deduplicated by id. A report for a session the person already has that scan for is acknowledged with `note: 'already_scanned'` and not stored.
- `decide(id, 'accepted'|'declined', by)`. Accepting writes a `talk_scans` row with `via: 'report'`, `id = 'report-' + id`, and `scanned_at` at the session's start (for `in`) or its end (for `out`). Deciding twice is a no-op that returns the first decision.
- CLI: `community-agent missed --event <slug>` lists open reports with counts (`3 open of 11 reported`). `--accept <id>` and `--decline <id>` decide one; `--accept-all` is refused, so each report is looked at.
- Crew control: `GET /api/crew/missed` and `POST /api/crew/missed { id, decision }`.

- [ ] **Step 1: Write failing tests:**
  - `an accepted report counts as attendance` → `talksAttended` includes the session after accept.
  - `declining leaves no scan`.
  - `deciding twice keeps the first decision`.
  - `a report for a scan that exists is not stored`.
  - `the CLI prints open of reported`.
  - `--accept-all is refused`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"Missed-scan reports: attendees report, organisers accept or decline one by one"`.

### Task 9: Volunteers and speakers on file, and emailable

**Files:**
- Create: `lib/volunteers.js`, `lib/cli/people.js`, `templates/speaker-welcome.txt`, `templates/speaker-guide.txt`, `templates/volunteer-welcome.txt`
- Modify: `lib/schema.js` (`volunteers`), `lib/segments.js` (segments `speakers`, `volunteers`), `lib/cli/send.js` (the new segments, plus placeholders `session_title`, `session_time`, `hall_name`, `crew_url`), `lib/cli/index.js`
- Test: `test/people.test.mjs`, extend `test/cli-send.test.mjs`

**Interfaces:**
- Table: `volunteers (id identity pk, event_slug, key, name, email, role text default 'volunteer', source, status default 'confirmed', crew_link_id text null)`, unique `(event_slug, lower(email))`.
- CLI: `community-agent people import --event <slug> --kind volunteer --file <csv> [--commit]`. The columns are `name, email, role, hall`. Without `--commit` it is a dry run. A volunteer with a `hall` gets a crew link minted on commit (Task 7).
- Segments:
  - `speakers`: confirmed speakers with an email who are on at least one confirmed session.
  - `volunteers`: confirmed volunteers.
  - Both are one row per address. `registrationIds` is empty, so `pass_url` renders as "(no pass)" and the dry run refuses a template using `{{pass_url}}` for these segments.
- Placeholders:
  - `session_title`, `session_time` and `hall_name` cover the speaker's first session; a speaker on two sessions gets both, one per line.
  - `crew_url` is the volunteer's crew link, or empty.
  - A template using a placeholder the segment cannot fill is refused in the dry run, naming the placeholder.

- [ ] **Step 1: Write failing tests:**
  - `speakers segment leaves out a speaker with no confirmed session`.
  - `a speaker on two sessions gets both lines`.
  - `pass_url in a volunteers template is refused in the dry run`.
  - `volunteer import mints a crew link for a hall volunteer and the welcome shows it`.
  - `the dry run for speakers prints N of M speakers with an email`.
- [ ] **Step 2–4:** Run → FAIL, implement, run → PASS.
- [ ] **Step 5:** Commit `"Speakers and volunteers: on file, and emailable with send"`.

### Task 10: New-build reload, the conference demo seed, docs

**Files:**
- Create: `src/lib/buildCheck.js`
- Modify:
  - `lib/http/app.js` (`x-build` header on API replies, from the Vite manifest hash or `process.env.BUILD_ID`)
  - `src/main.jsx`
  - `lib/demo.js` (seed the conference: agenda from config, 40 invented registrations, about 300 scans across them including some with no check-out and some `early`, 60 ratings, 3 missed reports, a hall and a control crew link printed on the demo home)
  - `README.md` (a "Running a conference day" section)
  - `AGENTS.md` (talk check-in rules: never refuse, count talks, crew mode)
  - `docs/MIGRATION.md` (new tables)
- Test: `test/build-check.test.mjs`, extend `test/demo.test.mjs`

**Interfaces:**
- `buildCheck(currentBuild, seenBuild, storage): 'reload'|'ok'`: `reload` once per new build, guarded by a `sessionStorage` key `ca_reloaded_<build>` so a reload loop is impossible. Called on every API reply's `x-build`.

- [ ] **Step 1: Write failing tests:**
  - `a new build reloads once and only once`.
  - `the demo seeds a conference whose day app returns sessions and scans`.
  - `the demo's ratings summary has denominators`.
  - `npm run demo then GET /api/day with the demo pass` returns 200.
- [ ] **Step 2–4:** Run → FAIL, implement, `npm test`, `npm run lint`, `npm run build` → PASS.
- [ ] **Step 5: Time it.** From a fresh clone with `npm install` done, time `npx community-agent init --yes` with a conference through to `npm run demo` showing the day app. Record the time in the PR description.
- [ ] **Step 6:** Commit `"New-build reload, conference demo seed, and the conference-day docs"`.
- [ ] **Step 7: STOP.** Report the test count against Plan 1's 552 and the demo timing. Push `conference-day` and open a PR only with the owner's yes. Do not merge.
