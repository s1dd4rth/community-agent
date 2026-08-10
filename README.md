# buildathon

A platform for running hackathons and buildathons: registration through
judging, with the operational parts — badges, scanning, meals, mentors — that
usually get improvised on the day.

Extracted from the system that ran Tech for Good 2026 (1,031 registrations, 111
teams, 381 participants over one weekend). Rebuilt from scratch rather than
forked, because that repository is full of real people's data and cannot safely
be published.

**Status: usable.** Registration through awards, the optional modules, an HTTP
layer and a scanner a volunteer can open on their phone. Not yet battle-tested:
it has run zero events.

## Quick start

```bash
npm install
cp .env.example .env                       # DATABASE_URL, BADGE_SECRET, ADMIN_TOKEN
cp hackathon.config.example.js hackathon.config.js
npm run setup                              # creates the tables
npm start                                  # scanner at localhost:3000/scan
```

Mint a desk token, open the scanner on a phone, paste it in:

```js
import { mint } from './lib/stations.js'
await mint('Gate 2 — check-in A', ['checkin'])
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

## The day

Scan kinds are config, and so is who is entitled to each one:

```js
{ id: 'dinner_d1', label: 'Dinner — Day 1', prerequisite: 'checkin',
  eligibility: { source: 'team', path: 'overnight', equals: true } }
```

The scanner and the dashboard read the same rule, so they cannot disagree about
who was entitled — which is how a completed dinner service once displayed as
41%.

Nothing may be scanned before check-in, enforced by `prerequisite`. That single
line is what stops a walk-in collecting lunch. Check-ins are processed first
within a batch, because a desk that was offline all morning uploads them
alongside the meals that depend on them.

Refusals carry guidance, not just a status — and none of them says "turn them
away". A volunteer at a counter cannot adjudicate whether somebody was wrongly
withdrawn; the help desk can, in seconds.

`ops.wronglyClosed()` lists everyone you retired who has since tried to scan. It
is the only evidence a closure was wrong, because a retired badge is refused
rather than recorded. Run it after every meal service.

## Judging

Scores are normalised per judge against their own spread, so a team is not
punished for which judge reached their table. That is also why **judges must not
share a code**: `scores` is unique on (team, judge, round), so two people behind
one id means the second card silently replaces the first — every team ends up
with one score instead of two, and it looks like it worked until you read the
results.

`awards()` returns N **distinct** teams per track. It does not merely flag when
one team tops several dimensions — with a single judge giving straight fives,
that team would collect every award in its track against a promise of "three
different teams for three different things".

`coverage()` shows who scored how much and which teams rest on one opinion.
`capacity()` tells you before the event whether the panel is even possible:

```js
capacity({ teams: 111, judges: 7, windowMinutes: 120, judgesPerTeam: 2 })
// → feasible: false, minutesPerTeam: 3.8
```

Three point eight minutes is not enough for a team to demo anything. Run this
the week before, not the afternoon of.

## Optional modules

Switched on in config; each creates its own tables only when enabled.

**Milestones** — a checklist committed into every team's repository. Teams tick
where they already work, and an organiser reads the state of a hundred teams
without asking a question. Two warnings live in the code: ticking a box *is* a
commit, so a team can look active on every dashboard with an empty repository —
read it beside what is actually there. And an unreadable repo is its own state,
excluded from totals, never counted as zero.

**Mentor notes** — advice, never a score. Points are a recommendation that sits
beside the note for the panel. `save()` returns a result you must check, because
its predecessor cleared the form whatever happened and mentors watched notes
vanish believing they were filed.

**Coach** — automated feedback before a human reads a proposal. The sweep is
load-bearing, not a convenience: submitting queues a review, and the cooldown is
a batching window. Build only that half and teams sit unreviewed with nothing
telling them — thirty-nine were stranded that way. `health()` exists because a
failing scheduled job is silent by default; ask it rather than trusting a cron.

## The scanner

One HTML file, no build step, no dependencies — because a scanner that needs a
200KB download on venue wifi is a scanner that does not start.

It **queues offline**. Venue wifi fails at exactly the moment four hundred
people arrive; scans go to localStorage and upload when signal returns. The
volunteer is told the queue is saving and told not to stop.

**Every refusal carries guidance**, served from the same place the API uses so
no two surfaces disagree — and none of it says turn anybody away. A volunteer at
a counter cannot adjudicate whether somebody was wrongly withdrawn.

**Manual entry is always available.** Bright sun defeats phone cameras more
often than anything else, and a lost badge must not mean a lost lunch. Typing
two letters searches by name.

## After the event

Feedback is authenticated by a **signed link, not a login** — the same HMAC that
signs badges. Asking several hundred people to sign in to answer five questions
is how you get a forty-response sample and then conclude the wrong things from
it.

Nothing on the form is required, and one bad field does not throw away the good
answers: validation drops what it cannot use and keeps the rest.

`summary()` reports the **response rate alongside every average**, and the
distribution alongside every mean. An average over eleven per cent of the room
is an anecdote wearing a number's clothes, and post-event feedback is exactly
where that gets quoted in a report for a year. A 3.0 made of 1s and 5s is a
different event from a 3.0 made of 3s, and only one of them has a problem to
find.

## Deploying

`npm start` runs it on anything with Node. The same handler is a single Vercel
function via `api/index.js` — one function for every route, because the Hobby
plan allows twelve and a file per endpoint hits that ceiling immediately.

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
- **2 — the weekend loop** · registration, teams, proposals, review, repos ✓
- **3 — the day** · scanning, stations, meals, ops dashboard ✓
- **4 — judging** · scorecards, per-judge normalisation, awards ✓
- **5 — extras** · milestones, mentor notes, AI coach ✓
- **6 — the surface** · HTTP layer, scanner UI ✓
- **7 — after** · thank-you mail and feedback ✓
- **next** · an ops screen, and running it for real

## Licence

MIT. See `PRIVACY.md` before deploying: this software processes personal data,
often about students and sometimes about minors.
