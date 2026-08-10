# buildathon

A platform for running hackathons and buildathons: registration through
judging, with the operational parts — badges, scanning, meals, mentors — that
usually get improvised on the day.

Extracted from the system that ran Tech for Good 2026 (1,031 registrations, 111
teams, 381 participants over one weekend). Rebuilt from scratch rather than
forked, because that repository is full of real people's data and cannot safely
be published.

**Status: Phase 2.** Config, mail, and the weekend loop — registration through
repositories. Not yet usable for a live event: no scanning, no judging.

## Quick start

```bash
npm install
cp .env.example .env                       # DATABASE_URL, provider keys
cp hackathon.config.example.js hackathon.config.js
node bin/send-test.mjs you@example.com     # dry run
node bin/send-test.mjs you@example.com --send
```

`mail.provider` defaults to `console`, which prints instead of sending. Leave it
there until you are certain.

## The flow

```
registration  →  teams  →  proposals  →  review  →  repos
   (log)        (owned)   (versioned)  (explicit)  (on validation)
```

**Registrations are a log, not state.** An append-only record of what somebody
typed into a form. Import turns them into participants once; it is idempotent
and never deletes.

That is the opposite of the system this came from, where a sync rebuilt teams
and participants from registrations on every run. Every operational scar traces
back to it: a track set on a team was reverted by the next sync, moving one
person between teams meant editing her registration's team *name*, and three
people spelling their team differently became three teams.

**Teams are identified by code, never by name.** Names change; identity does not.

**Proposals are versioned.** A review points at the exact version it read, so
"what did the reviewer actually approve?" is answerable — and `driftSinceReview`
tells you when a team changed the thing afterwards.

**Repositories are created on validation**, not on registration. Creating one
per registration means hundreds of empty repos and invitations that expire
before the event starts — GitHub invitations die after seven days.

## Two rules the code enforces

**Every send path defaults to a dry run.** `--send` is always explicit. This is
not politeness; the system this came from once told fifty-two teams they had
written no code, and some of them had.

**Sends are idempotent by construction.** Pass `once: { kind, key }` and a
unique index guarantees it goes exactly once, however many times the script
runs. Its predecessor solved this six separate times as six database columns.

## Configuration

`hackathon.config.js` is the event: tracks, rubric and weights, awards, scan
kinds, and mail. Validation runs at startup and reports every problem at once —
weights that do not sum to 1, a scan prerequisite naming a kind that does not
exist, an end date before the start.

## Roadmap

- **1 — core** · config, mail adapter, send ledger ✓
- **2 — the weekend loop** · registration, teams, proposals, review, repos ← *here*
- **3 — the day** · scanning, stations, meals, ops dashboard
- **4 — judging** · scorecards, per-judge normalisation, awards
- **5 — extras** · milestones, mentor notes, AI coach

## Licence

MIT. See `PRIVACY.md` before deploying: this software processes personal data,
often about students and sometimes about minors.
