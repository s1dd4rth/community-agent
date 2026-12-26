# Migration: build the platform the way t4g is built

**Status:** plan, nothing implemented
**Written:** 18 August 2026

## Why this reverses an existing decision

`buildathon-agent` ships four hand-written HTML pages with no build step and one
runtime dependency. The stated reason is that a scanner has to start on
collapsing venue wifi.

The event disproves it. **t4g's scanner is React**, and it took 1,877 scans
across 14 stations over two days. In the participant survey **check-in scored
4.69, the highest of any category**, with Wi-Fi second at 4.34. The thing the
rebuild was protecting against is the thing that went best, and the platform
paid for that protection by losing 32 pages of working, tested interface.

The offline behaviour was never a consequence of hand-written HTML either.
`src/pages/Scan.jsx` carries a real queue — `scanQueue.js`, `navigator.onLine`,
localStorage-backed pending scans — and its own comment calls itself "the one
screen that must work offline". It was built deliberately, in React, and it
held.

So the plan is to stop maintaining a second, weaker interface and bring the
proven one across.

## What actually exists, which is not what the README implies

The surprise on inspecting both repositories:

| | `buildathon-agent` | `t4g` |
|---|---|---|
| Core logic modules | **20** (6,504 lines) | — |
| HTTP endpoints | 10 API + 5 pages | 16 called by the UI |
| Interface | 4 HTML files | **32 pages**, 12 components |
| Tests | 13 files, 130 tests | — |
| Runtime dependencies | 1 | 8 |

**The platform's core is largely complete and mostly unreachable.** There are
twenty library modules — registrations, proposals, teams, badges, milestones,
repos, mentors, review, codes, links — and only six route files. Registration
logic exists; there is no way to register. The gap is the HTTP surface and the
interface, not the engine.

And the UI code is portable. `src/` holds **no participant data**: the only real
address in it is the organiser's own contact, and every other one is an
`example.com` placeholder. The clean-room constraint that keeps the t4g
repository private applies to the database, the snapshots and the scripts — not
to the pages.

(That sentence originally quoted the address literally, and CI rejected the
commit for it. The check is right: this repository is published, and an address
in prose is still an address. It is also a fair demonstration of the rule the
whole plan rests on — the pages are portable, the data is not.)

That changes the shape of this work from "rebuild 32 pages" to "copy 32 pages
and rewire them", which is a different order of effort.

Copying, not sharing: t4g is frozen and the two repositories are allowed to
diverge from the moment a page lands here. See the decision below.

## Target

One repository, three surfaces, one deployment:

- **Participant site** — React + Vite + Astryx. Home, register, tracks,
  timeline, find-a-team, submit-proposal, team-status, FAQ, feedback,
  recognition. 18 pages, read on a phone, over a normal connection.
- **Operational screens** — the same React app. Scanner, ops, judge, print,
  badges, certificates. 14 pages, used by staff on known devices.
- **API** — the existing `lib/http` router behind a single function. This part
  stays exactly as it is and is the better design: t4g spends 12 of Vercel's 12
  Hobby functions on separate files; the platform spends one.

Astryx is the reason the interface half is tractable at all. It is MIT, 170+
React components, and its CLI serves agent-ready docs over MCP — which is the
capability that makes scaffolding pages fast rather than merely possible. Pin
`0.4.3`; see the decision below for what that costs and what it needs.

## What the README stops being able to claim

These are load-bearing sentences in the README, the DevRel report and the blog
post. They have to change deliberately rather than quietly.

| Claim today | After |
|---|---|
| One runtime dependency | Around eight: React, ReactDOM, react-router, three Astryx packages, Neon |
| No build step | Vite build |
| Scanner starts instantly on venue wifi | ~365 KB first load, cached after |

The 365 KB is react-vendor 211, jsQR 128, the route itself 14, plus a 140 KB
stylesheet. A station is configured once per desk per morning, so this is a
one-time cost on a device that then holds it all day. The honest framing is
that it was measured at a real event rather than assumed away.

**Worth doing regardless:** the stylesheet is larger than the scanner, and jsQR
does not need to block first paint. Trimming that is a smaller job than
maintaining a parallel HTML interface forever.

## Phases

Each phase leaves the repository working and shippable. No phase depends on a
later one.

### 1 · Expose what already exists (no UI)

Add routes for the library modules that have none: `register`, `proposal`,
`team-status`, `consent`, `invite`, `reconfirm`, `badge`, `board`, and the admin
reads behind `requireAdmin`. Follow the existing pattern in
`lib/http/routes/*.js`; the logic is already written and tested.

*Done when:* every module is reachable over HTTP and the demo seeds exercise it.
*Risk:* low. This is wiring, and the tests exist.

### 2 · Bring in the build

Vite, React 19, react-router, Astryx. `public/` becomes the SPA build output;
the router keeps `/api/*` and stops serving pages. `server.mjs` serves the built
assets for self-hosting.

*Done when:* an empty shell renders, `/api/*` is untouched, and `npm test` is
still green without a browser.
*Risk:* medium. The demo mode currently registers `/` and must yield it to the
SPA. Note the trap already recorded in `pages.js`: ES imports are hoisted, so
route registration order is decided at import time, not by where the `if` sits.

### 3 · Move the operational screens

Scanner first, because it is the one with real evidence behind it and the one
whose regression would be most expensive. Then ops, judge, print, badges,
certificates. Rewire each page's `fetch` calls to the platform's endpoints.

*Done when:* a scan recorded through the React scanner appears in the demo's
ops screen, offline queue included.
*Risk:* medium. `scanQueue.js` moves across unchanged — it is the asset here,
not the thing to improve.

### 4 · Move the participant site

The remaining 18 pages. This is the largest phase and the one that closes the
actual gap: today an adopter gets the operational half and has to build every
screen a participant ever touches.

The nine files in `src/data/` are event-specific content — tracks, agenda, FAQ,
conduct, timeline, workshop, team rules, past events. They become configuration,
which is what `hackathon.config.js` is for.

*Done when:* someone can register, form a team, submit a proposal and read their
status, against demo mode, without touching the database.
*Risk:* medium, and mostly content rather than code.

**Done.** Registration, team formation, the team page and the content pages all
exist. Two things were decided differently from the plan above, both on
purpose:

*Content is validated leniently, not strictly.* Everything else in
`hackathon.config.js` fails at startup, deliberately, because a wrong scan kind
surfaces at 3 AM as a refused badge. Prose is not that. Held to the same
standard, a missing heading in the code of conduct would stop the server
booting — so editing the FAQ on the morning of the event could take check-in
down with it. A malformed page is dropped and reported at `/api/content`
instead, and the operational half is untouched by anything written there.

*Three shapes, not nine pages.* Read together, those nine files are a list of
questions, a list of titled sections, and a set of times with things happening
at them. `agenda` and `timeline` are the same shape. Building a component per
page would have meant an adopter with a tenth kind of page writing React to
publish a paragraph; a `kind` and a `slug` means they write config and get
`/whatever` for free.

`tracks` and the awards were already config and stayed there. `workshop` and
`pastEvents` were not ported as their own shapes: both are marketing pages
specific to one event, and `sections` carries their content perfectly well.
An adopter who wants a bespoke landing page should build one rather than bend
a schema.

### 5 · Make the claims true again

Rewrite the README's opening, the provenance section, and the deployment notes.
Re-record the numbers. Decide what the blog post and the DevRel report should
say, since both quote the old ones.

## What must survive the move

Not negotiable, and each one cost something to learn:

- **The offline queue**, exactly as `scanQueue.js` implements it.
- **Refusal messages that never tell a volunteer to turn anyone away.** A person
  at a counter cannot adjudicate whether somebody was wrongly withdrawn.
- **Denominators per scan kind.** Meals divided by everyone who ever registered
  is how a finished dinner service reads as 41%.
- **Three separate credential kinds.** Volunteers hold station tokens on their
  own phones for two days.
- **A send is recorded only when the provider confirms it.**
- **Signed links verified against the server before any are sent.**

## Decisions taken

### The plain-HTML scanner goes — in phase 3, not before

Decided. Keeping both means maintaining two scanners forever and the second one
rots.

**It cannot be deleted yet.** `buildathon-agent` has no `src/`, no React and no
replacement: `public/scan.html` is the only scanner it has, and `pages.js` reads
it at module load, so removing it today would throw at import and 500 every
route — the exact failure the config bug just produced. It goes when the React
scanner lands and a scan recorded through it appears in the demo's ops screen.

The other three HTML files (`ops`, `feedback`, `feedback-admin`) follow the same
rule: each is deleted by the phase that replaces it, never ahead of it.

### Astryx 0.4.3 is the target, and it has been tried

Decided, and verified rather than assumed. The upgrade was run against t4g on a
throwaway branch on 18 August: **it builds, and Recognition, Tracks, Register
and Timeline all render with no console errors or warnings.** 21 components
across 34 files came through three minor boundaries with **no source changes at
all** — only `package.json` and the lockfile moved.

Two things it needs, neither obvious:

- **`@stylexjs/stylex` must go to `^0.19.0`.** `core@0.4.3` peer-requires it and
  the install fails outright on 0.18.3.
- **The lockfile has to be regenerated.** `theme-neutral@0.1.4` peer-pins
  `core@0.1.4`, so the four packages only move together. Incremental installs
  deadlock; delete `package-lock.json` and install once.

And a cost to carry into the size budget: **the astryx chunk grows 166 KB →
302 KB, up 82%**, with the stylesheet 140 → 156 KB. That lands on every route
including the scanner, in the opposite direction from the trimming this plan
asks for. It is one cached download per device per day, and it is the number to
watch.

The version moves fast: 0.1.4 shipped 7 July, 0.4.3 on 16 August. Pin exactly
rather than with a caret, and upgrade deliberately.

### t4g stays on 0.1.4

The upgrade was **not** applied to t4g and the branch was deleted. The event site
is finished, it serves a `/recognition` page people may still be opening, and the
upgrade buys it nothing today. The value is the platform adopting 0.4.3 from the
start, where there is no existing code to break.

### Only the platform changes. t4g is frozen.

Decided. `t4g` is the record of what happened on 8–9 August 2026 and stops
there. It is not refactored to sit on top of the platform, not upgraded to
0.4.3, and not kept in step as the platform moves.

What that means in practice:

- **Pages are copied out of t4g, not shared with it.** There is no common
  package and no sync job. Once a page lands in the platform, the t4g copy is
  historical and the two are allowed to diverge.
- **t4g gets fixes only if the live site breaks.** It still serves
  `/recognition` and the certificate desk. Nothing else.
- **The platform is the only thing published.** One repository to review, one
  README to keep true, one set of claims to defend.

The alternative — making t4g a thin configuration of the platform — would be
tidier and is the wrong trade. It couples a finished, working site to a
platform in the middle of changing its entire interface layer, and buys nothing
for an event that has already happened.

The direction of copying matters and only runs one way: **out of t4g, into the
platform.** Anything improved during the port stays in the platform. t4g is not
updated to match.

## Still open

1. **Demo mode after the SPA lands.** PGlite behind the API still works; the
   landing page at `/` has to negotiate with the client router.

## What this does not change

The honest claim survives intact and should stay in the README: the designs are
proven at a 1,031-registration event, and this implementation has still run
none. Moving proven interface code across raises the odds; it does not make the
platform battle-tested, and nothing here should be written as though it did.

## From buildathon-agent

`buildathon-agent` is now `community-agent`, a clean break with no compatibility
layer. Three renames, and the old names are not read anywhere:

- `hackathon.config.js` is now `community.config.js` (and `hackathon.config.example.js` is `community.config.example.js`).
- `HACKATHON_CONFIG` is now `COMMUNITY_CONFIG`.
- `HACKATHON_CONFIG_JSON` is now `COMMUNITY_CONFIG_JSON`.

Rename your config file and set the new variables on your host before you deploy.

The `.env` keys that change are the two above: `HACKATHON_CONFIG` becomes
`COMMUNITY_CONFIG` and `HACKATHON_CONFIG_JSON` becomes `COMMUNITY_CONFIG_JSON`.
Every other key (`DATABASE_URL`, `ADMIN_TOKEN`, `BADGE_SECRET`, the mail keys)
keeps its name.

### Reshaping the config: one event becomes `events[]`

A buildathon-agent config ran one event from blocks at the top level. A
community-agent config runs any number, so those blocks move inside an entry
of `events[]`, and the archive's `site.events` joins them there. The old keys
are refused by name — `event`, `tracks`, `rubric`, `awards`, `scanKinds`,
`milestones`, `modules` at the top level, and `site.events` — each with
"<key> moved into events[] — see docs/MIGRATION.md (From buildathon-agent)",
rather than validating with no events and every feature quietly off.

Before (buildathon-agent):

```js
export default {
  event: { name: 'Build for Good 2027', start: '2027-03-06', end: '2027-03-07',
           timezone: 'Asia/Kolkata', venue: 'Your College, Your City' },
  site: {
    name: 'Riverside Makers', url: 'https://example.org',
    events: [{ slug: 'making-things-people-keep', title: 'Making things people keep', start: '2027-04-18', format: 'meetup' }],
  },
  tracks: [{ id: 'health', label: 'Health' }],
  rubric: { round: 'expo', dimensions: [{ id: 'impact', label: 'Impact', weight: 1 }] },
  awards: { /* … */ },
  scanKinds: [{ id: 'checkin', label: 'Check-in' }],
  modules: { milestones: true, mentorNotes: true, coach: false },
  milestones: [ /* … */ ],
  coach: { provider: 'echo' },
  mail: { from: 'Riverside Makers <hello@example.org>', provider: 'console' },
}
```

After (community-agent):

```js
export default {
  timezone: 'Asia/Kolkata',
  site: { name: 'Riverside Makers', url: 'https://example.org' },
  events: [
    {
      slug: 'build-for-good-27', type: 'hackathon', title: 'Build for Good 2027',
      start: '2027-03-06', end: '2027-03-07', venue: 'Your College, Your City',
      tracks: [{ id: 'health', label: 'Health' }],
      rubric: { round: 'expo', dimensions: [{ id: 'impact', label: 'Impact', weight: 1 }] },
      awards: { /* … */ },
      scanKinds: [{ id: 'checkin', label: 'Check-in' }],
      modules: { milestones: true, mentorNotes: true, coach: false },
      milestones: [ /* … */ ],
      coach: { provider: 'echo' },
    },
    // What was site.events: each archive entry is an event too.
    { slug: 'making-things-people-keep', type: 'meetup', title: 'Making things people keep', start: '2027-04-18' },
  ],
  mail: { from: 'Riverside Makers <hello@example.org>', provider: 'console' },
}
```

`event.name` becomes the event's `title`, and it needs a `slug` (the address
of its page and the value every row of its data carries). `event.timezone`
becomes the top-level `timezone`, which an event may override with its own.
`type` decides which features start ticked; `modules` changes them per event.
Use the slug you choose here in the SQL below.

### Upgrading a database that already has an event in it

A buildathon-agent database ran one event, so its rows carry no event. Every
event-specific table now has an `event_slug` column, and the upgrade adds it
with the value `''` rather than guessing which event the rows belong to.

1. **Re-run setup after upgrading** (`npm run setup`, or `community-agent setup`).
   It adds the `event_slug` columns and the per-event unique indexes, and keeps
   every row. Until it has run, the code asks for columns the database does not
   have.
2. **Give the old rows their event.** Rows with `event_slug = ''` belong to no
   event, so no screen, count or command reaches them. That includes station
   tokens and judge codes minted before the upgrade: every scanner and judging
   request made with one, at any event and whether or not it names one, is
   answered `403 { "ok": false, "error": "credential_needs_event", "message": … }`,
   the message telling the organiser to issue a new one or backfill it. Nothing
   is recorded. Either mint new ones for the event with `stations.mint()` and
   `judging.addJudge()`, or give the old rows their event with the SQL below
   (`stations` and `judges` are in the list). Old
   feedback links for participants left at `''` stop working until those
   participants are backfilled.

   Pick the slug of the event in `community.config.js` that these rows belong
   to, and run, for each table below that exists in your database:

   ```sql
   update <table> set event_slug = '<slug>' where event_slug = '';
   ```

   The tables: `registrations`, `participants`, `teams`, `team_events`,
   `proposals`, `reviews`, `repos`, `stations`, `scans`, `scan_rejects`,
   `presence_log`, `judges`, `scores`, `feedback`, `mentor_notes`,
   `coach_reviews`.

   Do it in one transaction, and count first
   (`select count(*) from <table> where event_slug = ''`) so you can say how
   many rows moved.

### Upgrading to the conference-day features

New tables, all created by `community-agent setup` (or `npm run setup`) and only for events that switch the feature on. Every one carries `event_slug text not null` and per-event uniques, so nothing here touches an existing row.

| Feature | Tables |
|---|---|
| `agenda` | `halls`, `sessions` |
| `talkCheckin` | `talk_scans`, `session_live` |
| `ratings` | `talk_ratings` |
| `missedScans` | `missed_scans` |
| `speakers` | `speakers`, `session_speakers` |
| `crew` | `crew_links`, `crew_log`, `volunteers` |

`conference` events have all six on by default; any other event type has none until `modules` turns them on. Re-run setup after upgrading and after switching a feature on. There is nothing to backfill: a conference that already has registrations needs only its agenda (`community-agent agenda import`).

Two things to do before the conference day goes live:

- **A `conference` with `registration: false` and no `import` now fails config validation.** `talkCheckin` is on by default for a conference and it needs `registration` or `import` (there must be a list of people to check in). A Plan 1 conference that turned both off must either turn one back on (`modules: { registration: true }`, or `modules: { import: true }` if the list comes from a CSV), or switch the conference-day features off (`modules: { talkCheckin: false, ratings: false, missedScans: false }`).
- **Run `setup` before you deploy.** The conference-day tables do not exist until `community-agent setup` has made them, so `/api/day` answers 500 on a conference whose database has not been through setup.

### Feedback for every event type (Plan 3)

`feedback` is now pre-ticked for **all three event types** (meetup, conference, hackathon), and its requirement changed from `needs: ['teams']` to `needsAny: ['registration', 'import', 'teams']`. This reverses Plan 1's Ruling 11 and restores the spec's "every event type". It is keyed on the attendee's pass, not on a participant code: the link is `<site>/feedback?k=reg:<id>&s=<signature>`, signed with `signScoped('feedback', …)`, and the event comes from the registration, never from the URL. The old `?c=<code>&s=…` links keep working for hackathons.

- **A meetup or conference with `registration: false`, no `import`, and no teams now fails config validation**, because feedback is on by default and has nobody to ask. Turn one of those back on, or switch feedback off (`modules: { feedback: false }`).
- **Re-run setup** (`community-agent setup`) so the `feedback` table exists for events that did not have it.
- **Send the invitation with `community-agent send --template feedback --to checked-in`** (a `feedback` template ships with the package; the placeholder is `{{feedback_url}}`, one link per pass). It is recorded in the send ledger as `feedback:<event>`, and `/feedback/summary` counts those as `invited`. A hackathon's old rows recorded as `feedback` (kind with no event) are no longer counted: re-record them as `feedback:<slug>` if you want the old rate.
- **Questions** come from `events[i].feedback.questions` (`{ ratings: [[id, label]], open: [[id, label]] }`) when set; otherwise the defaults, with the hackathon-only ones (mentors, judging) shown only when `teams` is on.
- The summary now reports `invited` (ledger) and `checkedIn` (door, confirmed registrations only; `null` when check-in is off) beside the responses. `population` and `unattributed` are gone from the old per-code ledger count.

### Re-run setup before deploying Plan 3 (certificates, badges, the send ledger)

Plan 3 changed one table and added config, nothing else you must backfill.

- **`mail_sends.subjects` (new column, text, nullable).** It records which passes an email carried, as a JSON array such as `["reg:10","reg:11"]`. A certificate email lists every pass an address holds, and this is how a later pass is told from a repeat: an address is mailed again (a "top-up") only when it now holds a pass its earlier email lacked. Every older row is null, read as "carried everything", so nobody already mailed is mailed twice. `community-agent setup` adds it (`alter table … add column if not exists`); the server never does. **Run `npm run setup` (or `community-agent setup`) before you deploy.** Until then ordinary sends and registration confirmations still work (they fall back to the old behaviour), but `community-agent certificates --send` refuses with "run `npm run setup` (or `community-agent setup`) first", and the report counts every certificate address already mailed as fully sent.
- **`feedback` is pre-ticked with `needsAny: ['registration', 'import', 'teams']`**: see "Feedback for every event type (Plan 3)" above. A meetup-only or conference-only database has no `participants` table and the summary and report no longer need one.
- **`certificates` (feature, conference only, needs `checkin` or `talkCheckin`).** Switched on per event with `modules: { certificates: true }` and configured under `events[i].certificates` (`kinds.participation | volunteer | speaker`, each with `title`, `wording`, `signatories`; `rule` for participation; optional `font`, backgrounds and signatures). It has no table of its own. A `volunteer` kind needs `crew` and a `speaker` kind needs `speakers`. Send with `community-agent certificates --event <slug> --kind <kind> [--send --confirm N]`; links are signed with `BADGE_SECRET`, which the server must have too.
- **`badges` (feature, no event type pre-ticks it).** `events[i].badges` (`attendee`, `speaker`, `volunteer`: https links) and `events[i].album` put the badge and photo-album links into post-event emails. Config only, no table.
- **`assets/`.** A Vercel deploy carries only `assets/**`, so a certificate font, background or signature referenced from anywhere else works on your machine and 404s on the server. Put those files under `assets/` in the project; `certificates` warns about any that are not.
