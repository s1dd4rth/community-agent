# community-agent

Run your community's events with an AI agent alongside you: meetups,
conferences and hackathons, from one config file. Registration with a signed
pass, check-in at the door, guarded mail, and for a hackathon everything from
teams through judging, plus the operational half — badges, scanning, meals,
mentors, the live floor — that usually gets improvised on the day.

Clone it, run `init`, and run your events on your own copy. There is no hosted
service and nobody to ask for an account.

The modules are small and explicit so an agent can drive them, and every path
that reaches a person is gated so it cannot drive them off a cliff. What an
agent may do on its own, what it must ask about first, and the checks it runs
before anything reaches a person are in [`AGENTS.md`](AGENTS.md).

community-agent grew from **buildathon-agent**, a hackathon-only toolkit, and
keeps its history: the commits, the designs proven at a 1,031-registration
hackathon, and the scars below are that project's. Upgrading a buildathon-agent
copy is covered in [`docs/MIGRATION.md`](docs/MIGRATION.md#from-buildathon-agent).

**Status: designs proven, implementation new.** That distinction is the whole
of the honest claim, and it is set out in [Provenance](#provenance) below.

## Quick start

```bash
git clone https://github.com/s1dd4rth/community-agent my-event
cd my-event && npm install
npx community-agent init
```

`init` asks what you are running and walks through it:

```
What are you running?                 Conference · Hackathon · Meetup series
What is the community called?         … then the event's title, address, dates, timezone, venue
Features a conference starts with:
  [x] registration  Registration
  [ ] import        Import registrations
  [x] checkin       Check-in at the door
  [ ] teams         Teams
  …
Change any? Like "-feedback,import" (Enter keeps these)
Where should the data live?           On this laptop · Neon (hosted Postgres)
→ writes community.config.js and .env (with fresh secrets), creates the tables
```

Then:

```bash
npm run build      # the web app, into dist/
npm start          # http://localhost:3000
```

`init` is re-runnable: run it again, or `npx community-agent event add`, to add
an event or tick a feature, and it adds the tables without touching existing
data. `npx community-agent init --yes` takes every default, for a script.

**`npm run build` is part of the sequence, not an optional extra.** Every screen
is a route in the web app, so an unbuilt checkout serves a 501 that says so
rather than a page. CI runs these commands in this order on a fresh clone,
which is the only way this stays true.

### Try it first, with nothing set up

Or don't set anything up: the public demo at
<https://community-agent-demo.vercel.app/demo> runs this repository with
`DEMO_MODE=1` and nothing else. Every person in it is invented, it resets on a
cold start, and it cannot send mail.

```bash
npm install
npm run build
npm run demo
```

Every event in your `community.config.js` — or, on a fresh clone with none,
in `community.config.example.js` — seeded at start-up. For the example that is
a meetup and a conference with registrations and door check-ins, and a
hackathon with teams, people, badge scans, part-finished judging and feedback.
It needs no `.env`: in demo mode it always uses its own admin token and badge
secret, even when `.env` has real ones (the tour prints the token, so it must
never be yours), and the `console` mail provider, so it cannot email anyone. `DEMO_MODE` counts as on only for `1` or `true`.

The hackathon half of the seed (teams, badge scans, scorecards) is written for
the example's tracks, scan kinds and rubric. Against a hackathon of your own
with different ones the demo still starts, but those invented teams, scans and
scores will not line up with your config. To see the demo as intended, point it
at the example: `COMMUNITY_CONFIG=community.config.example.js npm run demo`. Every name is invented
and every address ends `@example.org`. No database, no configuration, nothing
to clean up afterwards — the Postgres is compiled to WebAssembly and runs
inside the process, so it resets every time you stop it. Open `/` for the tour:
it opens with three short walks, one each for the meetup, the conference and the
hackathon, each ending at that event's post-event report (`/demo/report?event=<slug>`,
the same text `community-agent report` prints). The conference walk includes a
certificate PDF. Below them it lists each event with its checked-in-of-registered count, and prints the
station tokens and judge code it minted, because a demo that describes a
credential which does not work is worse than no demo.

It runs the real schema and the real queries. A hand-written fake would have
been smaller and would have drifted from the product inside a month.

A hosted copy from the buildathon-agent days, hackathon screens only, runs at
**[buildathon-pi.vercel.app](https://buildathon-pi.vercel.app)**. It resets on
every deploy.

### On this laptop, or on Neon

`init` asks where the data lives.

- **This laptop**: `DATABASE_URL=pglite:./.data/community`. PGlite, Postgres
  compiled to WebAssembly, keeps the data in a folder. Nothing to sign up for,
  and the right place to try your own config. **One process at a time**:
  PGlite holds the database in the memory of the process that opened it, so
  two processes on one folder would each save their own copy and one's writes
  would be lost. The first to open takes a lock (`.data/community.lock`, its
  pid inside); a second — `import --commit` while `npm run dev` is running, say
  — is refused with "Another process (pid N) has … open — stop the server
  first, or point DATABASE_URL at Postgres." A lock left by a process that
  crashed is taken over automatically.
- **Neon**: a hosted Postgres with a free tier, for a deployment people reach.
  Create a project at neon.tech, copy its `postgres://` connection string and
  give it to `init --where neon --database-url '<string>'` (or paste it when
  asked). Any other Postgres URL works the same way.

The schema and queries are the same in both, so moving from one to the other is
a change of `DATABASE_URL` and a `npm run setup`, not a port.

## What it does

A feature is switched on per event in `community.config.js` (`modules`). The
event's `type` is only a preset that decides which start ticked; any mix is
allowed. A feature no event switches on has no tables, its routes answer 404
and its screen is left out of the app.

| Feature | Meetup | Conference | Hackathon | What it is |
|---|:-:|:-:|:-:|---|
| Event pages and content | ✓ | ✓ | ✓ | `/events/<slug>`, past and upcoming, plus `content.pages` (FAQ, code of conduct, agenda) |
| Registration | ✓ | ✓ | ✓ | On the event page, with a confirmation carrying a signed pass |
| Check-in at the door | ✓ | ✓ | ✓ | `/checkin`: a desk code, then a pass or two letters of a name; queues offline |
| Import registrations | – | – | – | Buyers from a ticketing CSV, re-runnable and idempotent (below) |
| Guarded mail | ✓ | ✓ | ✓ | `send`: dry run, a count to confirm, a send ledger, unsubscribe, quota handling |
| Teams | | | ✓ | Forming and joining, a team's own page by signed link |
| Proposals and review | | | ✓ | Versioned proposals; a review points at the version it read |
| Team repositories | | | ✓ | Created on validation, not on registration |
| Badge scanning | | | ✓ | `/scan` and `/ops`: meals and other scan kinds, gated on check-in |
| Judging | | | ✓ | Per-judge normalisation, distinct awards per track |
| Milestones, mentor notes | | | ✓ | Optional |
| Proposal coach | | | – | A model reviews a proposal before a human; off by default |
| Print | | | ✓ | Badges, table cards, role cards, certificates |
| Feedback | | | ✓ | Signed-link form and a summary that leads with the response rate |

✓ ticked by the preset · – available, off by default · blank: needs teams, so
hackathon only in this version.

### The command line

`npx community-agent <command>`; `--help` after any of them prints its options.

| Command | |
|---|---|
| `init` | Set up a community and its first event. Re-runnable. |
| `event add` | Add an event to `community.config.js`. |
| `setup` | Create the tables the config's events need. |
| `import` | Add buyers from a ticketing CSV. Dry run unless `--commit`. |
| `agenda import` | Load halls, sessions and speakers from the config, a CSV or Sessionize. Dry run unless `--commit`. |
| `posters` | Write one SVG per hall per IN and OUT, with the hall's QR, to print. Reads halls from the database, so imported halls are included. |
| `crew add`, `crew list`, `crew revoke` | Make, list and stop the links hall crews and control open. |
| `people import` | Add volunteers from a CSV; a hall gets a crew link. Dry run unless `--commit`. |
| `missed` | List the scans attendees say were missed; `--accept <id>` or `--decline <id>` decides one. |
| `send` | Email one segment of an event. Dry run unless `--send --confirm <N>`. |
| `status` | Per-event figures — registered, checked in, sent — each out of its total. |
| `mail:test` | Send one test message to one address. |
| `key:check` | Check this machine's signing key matches the server's. |

`send` is the one that reaches people, so it is built to be run three times:

```bash
community-agent send --event riverside-conf-27 --template reminder --to registered
#   312 will get "See you at Riverside Conf 2027" via resend (0 already sent, 2 opted out, of 314 in registered).
#   One full message, as the first of them would get it: .data/previews/…
community-agent send --event riverside-conf-27 --template reminder --to registered --test you@example.org
community-agent send --event riverside-conf-27 --template reminder --to registered --send --confirm 312
```

The dry run writes one fully rendered message to `.data/previews/` to read.
`--confirm` must equal the count the dry run would print at that moment, so a
list that grew between the dry run and the send is refused rather than mailed.
Segments are `registered`, `checked-in`, `not-checked-in`, `speakers` and `volunteers`. A segment is one
message per address: someone who bought three tickets gets one message, and
`{{pass_url}}` in it lists all three passes ("Pass 1 of 3: …"); the dry run
says how many addresses hold more than one.

`send --send` also refuses, naming what to fix, while `site.url` is
`localhost`/`127.0.0.1` (every link would point at your laptop) or `mail.from`
is an `@example.org`/`@example.com` placeholder — what `init` writes until you
change it.

**Sending door passes for a hosted deployment? Run `npm run key:check` first.**
The passes are signed on this laptop with its `BADGE_SECRET`, and the server
at the door checks them with its own; if the two differ, every pass is refused
at the door. A template using `{{pass_url}}` is refused outright when no pass
can be signed (`BADGE_SECRET` unset or under 16 characters).

`reminder` is the one template shipped ready for `send`
([`templates/reminder.txt`](templates/reminder.txt)): a subject line and a short
body using `{{first_name}}`, `{{event_title}}`, `{{pass_url}}` and
`{{unsubscribe_url}}`. Write your own as `templates/<name>.txt` in your project
and send it with `--template <name>`; [`templates/README.md`](templates/README.md)
has the format and the placeholders, and any other `{{…}}` stops the command
before anything is read or sent. `welcome.txt` and `registration.txt` are used
by other parts of the app (the hackathon team welcome and the registration
confirmation), not by `send`.

### Importing from a ticketing tool

For a paid event: sell through your ticketing tool and import the buyers. Give
the event `registration` off and `import` on, so its page shows no free sign-up
form (and the form's POST answers 404), and point `registrationUrl` at the
ticket page so the page links there instead:

```js
{ slug: 'riverside-conf-27', type: 'conference', /* … */
  registrationUrl: 'https://tickets.example.org/riverside-conf-27',
  modules: { registration: false, import: true } }
```

`import` needs no other feature; check-in works on imported buyers as on site
sign-ups (it needs `registration` or `import`).

```bash
community-agent import --event riverside-conf-27 --csv export.csv --map ticket9
community-agent import --event riverside-conf-27 --csv export.csv --map ticket9 --commit
```

Mappings are in [`docs/import-mappings/`](docs/import-mappings/README.md).
**Only `ticket9` has been checked against a real export.** `konfhub`, `luma`,
`eventbrite` and `razorpay` are marked `"_unverified": true`: they were written
from memory of each tool's export, so compare your header row and edit the
mapping before relying on one. A header that does not match shows up in the dry
run as invalid rows, not as an import.

### Mail providers

`mail.provider` in `community.config.js`. `MAIL_PROVIDER` overrides it for
every command that sees it, including from `.env`, until you remove it — so
`init` does not write it, and you should not leave it in `.env` by accident.
`send` names the provider it will use in the dry run and in the result, and
`send --send` refuses while the provider is `console`, because console prints
instead of sending; console prints are never recorded as sent.

| Provider | Needs | |
|---|---|---|
| `console` | nothing | The default. Prints instead of sending. Leave it here until you are certain. |
| `resend` | `RESEND_API_KEY` | Resend's HTTP API. |
| `usesend` | `USESEND_API_KEY`, optional `USESEND_BASE_URL` | useSend, hosted or self-hosted. |
| `smtp` | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | Any SMTP server. |

A provider whose key is missing is an error, never a quiet fall back to
`console`: that would look exactly like a successful send. `mail:test` sends
one message to check the setup end to end.

## Using it with an agent

Five Claude Code skills in [`.claude/skills/`](.claude/skills) drive the usual jobs through the CLI:
`community-setup`, `import-attendees`, `send-email`, `run-the-day` and `close-out`. Open the repository
in Claude Code and ask, for example, "close out riverside-conf-27". Each skill is a short list of
commands, and each says never to send without your yes to the printed count, to send the test copy to
your own address first, and never to message a contact list by WhatsApp or SMS. The rules an agent
follows are in [`AGENTS.md`](AGENTS.md); `test/skills.test.mjs` fails if a skill names a command or flag
that does not exist.

## Not in this version

Said plainly, so nobody plans an event around something that is not here:

- **Payments.** No checkout, refunds or invoices. Sell through a ticketing tool
  and import the buyers. A registration carries a `source` and a `status` so a
  checkout can be added later without reshaping it.
- **Call for papers.** Use Sessionize or a form.
- **Gallery, live polls, announcements, partner enquiries.** An event can link
  its photo album (`album`); the rest are not built.
- **A hosted service.** Each organiser runs their own copy.
- **Feedback for meetups and conferences**, certificates and the post-event
  report are planned next and not here yet. Today feedback, printing and
  certificates belong to the hackathon's teams. The conference-day features
  (the agenda, talk check-in, ratings, missed-scan reports, speakers, volunteers
  and crew) are here: see "Running a conference day".

No dates are promised for any of these.

## Running it

```bash
npm install
cp .env.example .env                       # DATABASE_URL, BADGE_SECRET, ADMIN_TOKEN
cp community.config.example.js community.config.js
npm run setup                              # creates the tables your events' features need
npm run build                              # the web app, into dist/
npm start
```

That is what `init` does for you, by hand.

**On a serverless host, set `COMMUNITY_CONFIG_JSON` instead of copying the
config file.** A file sitting next to the code is not guaranteed to be deployed
with it: `community.config.js` is gitignored, and the config is loaded through a
dynamic import, which the bundler's file tracing cannot see. Both of those are
invisible until the first deploy 500s on every route, which is exactly how they
were found.

`npm test` needs none of that — no database, and **no build**. A contributor
working on the API should not have to install a front-end toolchain to run the
suite. The handful of tests that do need `dist/` skip themselves and say why,
and CI runs the suite both ways so the promise cannot quietly lapse.

`npm run lint` catches one class of mistake and has no opinion about
formatting. It exists because `vite build` compiles JSX without resolving
identifiers: a component referencing a helper that was never defined in that
file builds cleanly, keeps a green suite, and renders a blank page. That
shipped once.

| | |
|---|---|
| `/` | the web app |
| `/register` | the app's sign-up form, two required fields and the rest optional; the screen is there while an event has teams, and it registers for any event taking registrations (asking which when there are several), as `/api/register` does. Other events take sign-ups on their own page, `/events/<slug>` |
| `/team?c=…&s=…` | a team's own page: form or join one, write the proposal |
| `/scan` | the scanner — a volunteer opens this on their phone |
| `/api/scan/roster` | the roster, cached on the device so search works with no signal |
| `/checkin` | the door of a community event: a desk code, then a pass or a name |
| `/pass?r=…&s=…` | a registrant's door pass, linked from their confirmation |
| `/ops` | the floor: who is in, what is collected, what is going wrong |
| `/judge` | a scorecard, filled in standing at a team's table |
| `/print` | badges, table cards, role cards, certificates |
| `/feedback?k=reg:<id>&s=…` | what an attendee opens from the thank-you mail (a hackathon's `?c=<code>&s=…` links still work) |
| `/feedback/summary` | what the answers say |
| `/agenda`, `/faq`, … | whatever pages you wrote in `content.pages` |

**There is a build step now, and there did not use to be.** Every screen is a
route in one React app built with Vite; `public/` and the hand-written HTML that
lived in it are gone. The API is untouched by any of it — same handler, same
tests, and `npm test` still runs without a browser.

The reason for the change is in [`docs/MIGRATION.md`](docs/MIGRATION.md), and it
is worth reading before assuming the old approach was abandoned carelessly: the
argument for hand-written HTML was that a scanner has to start on collapsing
venue wifi, and the event it was built for disproved it. That scanner was React,
it took 1,877 scans across 14 stations, and check-in was the highest-rated thing
at the event.

### Two minutes on the hackathon half

[**docs/video/buildathon-agent.mp4**](docs/video/buildathon-agent.mp4) — 2:05,
1080p, captions burned in and no audio. It is the buildathon-agent explainer,
kept as history: it covers the hackathon screens only and predates meetups and
conferences. `docs/video/script.md` is the narration and
`node docs/video/build.mjs` re-cuts the film.

It used to say here that the product shots in it "cannot drift from the
software". That was wrong, and worth correcting rather than deleting: the build
composes the film from `docs/img/*.png`, which are ordinary files somebody has
to remember to retake. They were not retaken when the screens moved into the
React app, so for a while the video and this page both showed a UI that no
longer existed. **The film is currently one UI behind.** The stills below are
current; the video will be re-cut with the remaining screens.

### `/ops` — the floor

Collected *of eligible*, in words, with the percentage the smallest thing in the
row. Problems sit above the numbers, because a thing you have to go and look for
during a busy hour is a thing nobody looks at.

![The ops screen](docs/img/ops.png)

### `/feedback` — what a participant opens

No login: the link carries the code and its signature. Nothing on it is
required, and Send is always enabled.

![The feedback form](docs/img/feedback-form.png)

### `/feedback/summary` — what the answers say

The response rate is the headline. Under thirty responses the averages are
hidden outright rather than greyed, because a number on a screen gets read out
in a meeting whatever colour it is.

![The feedback summary](docs/img/feedback.png)

### `/team` — the only screen a participant writes to

No account. The emailed link is the credential, and it is a *different*
signature from the badge on their lanyard, because a badge spends two days face
up on a table. Every keystroke is kept on the device before anything is sent, so
a dropped connection at 1 AM costs nothing.

![A team's own page](docs/img/team.png)

Mint a desk token, open the scanner on a phone, paste it in:

```js
import { mint } from './lib/stations.js'
await mint('Gate 2 — check-in A', ['checkin'])
```

`mail.provider` defaults to `console`, which prints instead of sending. Leave it
there until you are certain.

## Provenance

The platform is a clean-room rebuild. Not a fork — the event repository holds
real people's data and cannot be published — so the code here is new code, and
it shares no file with the system that ran the weekend.

What that run settled, at this scale:

| | |
|---|---|
| Registrations | 1,031 |
| Teams formed | 279, of which 261 stayed live |
| Proposals through review, with repositories | 129 |
| Participants | 927 imported, 372 checked in |
| Badge scans | 1,877 |
| Scorecards | 204, across 111 teams judged |
| Feedback responses | 55 |

**Settled by that run — the rules.** Check-in gating every other scan. Each scan
kind carrying its own eligible population. Per-judge score normalisation. Awards
resolved to distinct teams. Refusal guidance that never tells a volunteer to
turn somebody away. Offline scan queues that are safe to replay. These are not
guesses that seemed reasonable; each one is a shape the weekend forced, and
several replaced a first attempt that failed in front of people.

**Not settled — this implementation of them.** The rules ran; this code did not.
And some of it is deliberately *unlike* what ran, because what ran was wrong:

| Behaviour here | What happened without it |
|---|---|
| A send is recorded only when the provider confirms it | A batch reported "9 sent" while all nine had failed |
| Quota and burst rate limits handled apart | A daily cap retried through, delivering nothing for an afternoon |
| Signed links checked against the verifier before sending | 256 people received a link signed with the wrong key |
| A test asserting every generated link has a route | `/feedback` had none, so every invitation would have 404'd |

Those are corrections, which means they are better than what shipped and have
never been proven at volume. The cheapest way to close that gap is to run this
alongside your own event — the scanner and the ops screen against a copy of
your data — rather than trusting a test suite written beside the code it tests.

**The demo is not evidence, and should not be read as any.** It is a few dozen
invented people across three invented events, on a Postgres compiled to
WebAssembly. It shows that the screens
work and that the numbers add up; it says nothing at all about four hundred
people arriving at once on wifi that is already failing. That distinction is the
entire content of "designs proven, implementation new", and it stops being true
the moment somebody quotes the demo as a track record.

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

### Which model reviews

`coachOne(row, ask)` takes the model as an argument, so the platform does not
care which one you use — or whether you use one at all. Pick it in config:

```js
modules: { coach: true },
coach: { provider: 'gemini', model: 'gemini-3.6-flash' },
```

| Provider | What it needs | When |
|---|---|---|
| `echo` | nothing | The default. Prints the prompt, returns **no verdict**. |
| `gemini` | `GEMINI_API_KEY` | One HTTPS call, no dependency. **Start here.** |
| `adk` | `npm install @google/adk` | Google's Agent Development Kit. |

**Run one sweep on `echo` first and read what you were about to ask.** It cannot
reach a model or a participant, and its feedback says in its own text that it
must not be sent — because a placeholder that looked like a review would
eventually be mailed to somebody.

**`gemini` is the one to use** unless you have a reason not to. A review is one
stateless call: a prompt in, a JSON object out, no tools and no memory. That is
a POST, and it keeps the one-dependency promise intact.

**`adk` earns its weight only when the coach needs to *check* something rather
than only read it.** Give it a tool that fetches the team's repository and it
can say "you describe a trained model, and there is no training code in the
repo" — the most useful sentence a reviewer can write, and one no amount of
prompting gets from the proposal text alone. That is a real agent loop and ADK
is the way into it. Short of that it is the same review with more moving parts.
It is an *optional peer* dependency, so it is never installed unless you ask —
`optionalDependencies` would have put 4.6 MB into every clone.

Two things the provider layer refuses, both because they reach a person:

- **A verdict outside `strong | needs_work` is an error, not a value.** Case is
  normalised, the set is not negotiable. A model answering `approved` would
  otherwise be stored raw, and a mail template branching on it would match
  neither arm and send that team nothing at all.
- **A verdict with empty feedback is an error.** `needs_work` with nothing to
  act on is the message that made forty teams feel ignored.

Pin the model. A floating alias like `-latest` can change mid-round, and then
two teams were held to standards that were not the same — invisible from the
outside, because both reviews look equally confident.

## The scanner

Part of the web app, and the same screen the event ran on: **1,877 scans across
14 stations over two days**, with check-in the highest-rated thing in the
participant survey at 4.69 out of 5.

It was a hand-written HTML file until recently, on the reasoning that a scanner
needing a 200KB download on venue wifi is a scanner that does not start. That
reasoning did not survive the event that tested it, and keeping a second, weaker
scanner alive would have meant maintaining both forever. `docs/MIGRATION.md` has
the argument.

The offline queue moved across near enough unchanged, because it is the asset
here rather than the thing to improve.

It **queues offline**. Venue wifi fails at exactly the moment four hundred
people arrive; scans go to localStorage and upload when signal returns. The
volunteer is told the queue is saving and told not to stop.

**Every refusal carries guidance**, served from the same place the API uses so
no two surfaces disagree — and none of it says turn anybody away. A volunteer at
a counter cannot adjudicate whether somebody was wrongly withdrawn.

**Manual entry is always available.** Bright sun defeats phone cameras more
often than anything else, and a lost badge must not mean a lost lunch. Typing
two letters searches by name.

## Check-in at the door

For meetups and conferences — a talk, an evening, a day of sessions — and any
event with `checkin` on. Every registration confirmation carries a **pass**: a link,
signed for that one registration with `BADGE_SECRET`, to a page with a QR on
it. At the door a volunteer opens `/checkin` on a phone, types a desk code, and
either scans the pass or types two letters of a name. Both are first-class,
because a flat battery or an email lost to spam must never be the reason
somebody waits. With no `BADGE_SECRET` the confirmation simply goes without a
pass, and the name still works.

It is not the scanner above, on purpose. That one checks a participant in once,
ever; here a check-in belongs to a **registration**, so somebody who comes to
ten events is checked in ten times. It keeps the scanner's habits, which are the
proven part: every check-in saved on the phone before it is sent, a second scan
that says when they arrived rather than refusing them, and no result that tells
a volunteer to turn anybody away. On a deployment with a `site` block and no
hackathon, `/scan` redirects to `/checkin`; with a hackathon configured, `/scan`
stays the badge scanner.

`npm run setup` creates the two tables it needs, `checkins` and
`checkin_desks`, when some event has check-in on. A feature no event switches
on gets no tables, its API answers 404 and its screen is left out of the app;
run `npm run setup` again after switching one on. `GET /api/features` lists
each event and what it switches on.

A desk code reaches one event's names (and an `organisation`, when a
registration's payload carries one) and nothing else — not addresses, not phones, not `/api/dashboard`. Codes are made,
listed and switched off with the admin token. Switched off, never deleted, so a
check-in can always say which desk recorded it:

```sh
# Make a code for one event (its slug from community.config.js). The response
# carries the code to hand the volunteer, and the desk's id.
curl -X POST https://your.site/api/checkin/desks \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"event":"first-meetup","name":"Front door"}'

# List them, for every event or for one.
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  'https://your.site/api/checkin/desks?event=first-meetup'

# Switch one off (or back on) by id.
curl -X POST https://your.site/api/checkin/desks/active \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"id":1,"active":false}'
```

`/api/dashboard` returns `checkedIn` beside `registrations` in each event's
count, and `checkedInAt` on each registration — the checked-in figure always
travels with its denominator.

## Running a conference day

For a conference with `agenda`, `talkCheckin`, `ratings`, `missedScans`, `speakers` and `crew`
on, which is what a `conference` event starts with. `npm run demo` shows all of it with invented
people: the tour page links a demo pass, the day app, a hall and a control crew link, and the hall
poster codes. Re-run `npm run setup` after switching any of these on.

**1. The agenda.** Put it in the config (`events[i].agenda` with `halls`, `speakers` and
`sessions`, times in the event's wall clock), or load it from a file, then look before you commit:

```sh
community-agent agenda import --event riverside-conf-27 --from config
community-agent agenda import --event riverside-conf-27 --from csv --file sessions.csv
community-agent agenda import --event riverside-conf-27 --from sessionize --file sessionize.json --commit
```

Without `--commit` it writes nothing and says what would be added, changed or withdrawn. A
session that disappears from a re-import of the same source is withdrawn, never deleted, and a
config import never withdraws a Sessionize one. Sessionize sessions are keyed on Sessionize's own
id, so a renamed room or title keeps its session.

**2. Hall posters.** Each hall door gets two posters, IN and OUT:

```sh
community-agent posters --event riverside-conf-27 --out posters
```

It writes `<hall>-in.svg` and `<hall>-out.svg`: the hall's name, IN or OUT in large type, and a QR
that opens the day app at `/day?h=<signed code>`. The code is signed with `BADGE_SECRET`, so a
poster cannot be invented for a hall that was never printed. It needs `site.url`. Halls come from
the database (so halls from a CSV or Sessionize import are included, after `agenda import --commit`),
or from the config's agenda when no database is configured (or its agenda tables are not set up yet, which it says).
A database it cannot reach is an error, not a fallback; file names are made safe.

**3. Crew links.** A hall manager opens a link on their phone, with no login. `crew add` makes one
and prints it once:

```sh
community-agent crew add --event riverside-conf-27 --role hall --hall main --label "Main Hall"
community-agent crew add --event riverside-conf-27 --role control --label "Control"
community-agent crew list --event riverside-conf-27
community-agent crew revoke <id>
```

A hall link opens `/crew`: the hall's session, Start and End, and a scan mode (IN or OUT) shown as
a full-width coloured band. A hall screen left in OUT before the talk has started says so in words
before it records anything. Control sees every hall at once and which ones need a nudge. Revoking
stops a link at once. A crew phone keeps every scan it takes on the device and resends it with the
same id until the server answers, so a dead spot in the hall loses nothing and a retry stores it once.

**4. The day app.** An attendee opens the pass link from their email (or the QR) and taps "Talks and ratings" on it; the phone remembers the pass after that. It lists the
agenda, scans a hall poster with the phone's camera, keeps every scan on the phone until it has
reached the server (so a dead patch of wifi loses nothing), and shows the talks they have been to.
A scan is always stored: early, late or between talks only changes the word shown, never whether
it counts. Attendance is counted in talks, not minutes. There is no
manual hall picker: with no camera the app says to ask the hall crew to scan the pass, which crew
do from the crew screen.

**5. Ratings.** After a talk they checked in to, the attendee gets a one-to-five star sheet with
tags and an optional comment. A rating sent before its check-in has reached the server waits on the
phone and is accepted when it has. It waits only until the session has ended plus six hours; after that the
phone drops it, and a missed-scan report is the way to get the attendance counted. The per-session summary (`summary()` in `lib/ratings.js`) puts
the number of check-ins beside every mean: "4.2 from 31 of 58 who checked in".

**How a scan finds its talk.** A scan is matched to a hall's talk by time. An IN up to 20 minutes
before a talk goes to that talk. A talk left running past its slot does not take the arrivals meant for the
next talk. A talk the hall manager started late keeps its full length. An OUT in a gap between two talks
goes to the talk people are leaving. Whatever the match, the scan is stored.

**6. Missed scans.** An attendee who was not scanned files a report from the day app. List them and decide each one
by hand; there is no accept-all:

```sh
community-agent missed --event riverside-conf-27
community-agent missed --event riverside-conf-27 --accept 3f6c9a2e-8b41-4d57-a0c3-5e7d1b9f2a64
```

**7. Speakers and volunteers.** Speakers come with the agenda. Volunteers come from a CSV
(`name, email, role, hall`); a volunteer with a hall gets a crew link, and a re-import never
revokes or re-issues one. Then email either group, dry run first:

```sh
community-agent people import --event riverside-conf-27 --kind volunteer --file volunteers.csv --commit
community-agent send --event riverside-conf-27 --template speaker-welcome --to speakers
community-agent send --event riverside-conf-27 --template volunteer-welcome --to volunteers --test you@example.org
community-agent send --event riverside-conf-27 --template volunteer-welcome --to volunteers --send --confirm 25
```

**New builds.** Every `/api` reply carries `x-build`. A phone that has had the app open since
before a deploy reloads once on its next request, and cannot loop; its queued scans are on the
device and survive the reload.

## After the event

Feedback is authenticated by a **signed link, not a login** — the same HMAC that
signs badges. Asking several hundred people to sign in to answer five questions
is how you get a forty-response sample and then conclude the wrong things from
it.

Nothing on the form is required, and one bad field does not throw away the good
answers: validation drops what it cannot use and keeps the rest.

`/feedback/summary` reports the **response rate alongside every average**, and
the distribution alongside every mean. Under thirty responses it hides the
averages outright rather than greying them — a number on a screen gets read out
in a meeting whatever colour it is, and post-event feedback is exactly where a
thin average gets quoted in a report for a year. A 3.0 made of 1s and 5s is a
different event from a 3.0 made of 3s, and only one of them has a problem to
find.

The denominator is invitations that actually went out, read from the send
ledger — not everyone who attended, and not everyone who registered.

## Deploying

`npm start` runs it on anything with Node 22 or newer. The same handler is a
single Vercel function via `api/index.js` — one function for every route,
because the Hobby plan allows twelve and a file per endpoint hits that ceiling
immediately.

`vercel.json` carries `includeFiles: {dist,assets}/**`. The built app is read from disk
with `readFileSync`, and Vercel's bundler traces imports rather than computed
paths, so a path assembled at runtime is not something it can see. The same goes
for certificate files: a font, background or signature named in
`events[i].certificates` must live under `assets/` in the project, or its
certificate links answer 404 on the deployment (the `certificates` dry run warns
about any that do not).

**It has been deployed.** The public demo linked under "Try it first" is one
deployment. The buildathon-agent demo before it was another, and its
first deploy 500'd on every route for exactly the reason in the quick start:
`community.config.js` is gitignored and never reached the deployment, and
pointing `COMMUNITY_CONFIG` at the committed example did not help either,
because the dynamic import is invisible to file tracing. `COMMUNITY_CONFIG_JSON`
carries the whole config and needs no file to exist.

The trap worth knowing before your own deploy: **anything the running instance
needs must be in the environment, not merely in the repository.** That has now
bitten three times on the same project — the config, then `BADGE_SECRET` (unset
for days, so every signed link was rejected and the demo advertised a feedback
page that told each visitor their link was invalid), then a config section added
in the repository while the deployed `COMMUNITY_CONFIG_JSON` still predated it,
leaving the new pages silently empty.

### Deploy your own: Vercel and Neon

Replace `<your-project>` below with the name you want for your Vercel project.
The repository is public, so you can import it into your own Vercel account;
nothing here needs the maintainers.

**A public demo.** No database, no secrets.

1. In Vercel, import the repository (or run `vercel` from a clone) and name the
   project `<your-project>`. The framework preset is "Node". Under "Other",
   the function receives a bare path instead of a full URL and every route
   answers 500. `vercel.json`
   already routes everything to the one function and bundles `dist/**` and
   `assets/**` (keep any certificate font, background or signature image under
   `assets/`), and the build command is `npm run build`.
2. Set one environment variable, `DEMO_MODE=1`, and nothing else. Do not set
   `DATABASE_URL`, `ADMIN_TOKEN`, `BADGE_SECRET`, `MAIL_PROVIDER`, mail keys or
   `COMMUNITY_CONFIG_JSON`.
3. Deploy. With no config of its own the demo shows
   `community.config.example.js`, with invented people at `@example.org`. In
   demo mode the app always uses its own admin token, `demo-admin-do-not-reuse`,
   and the `console` mail provider, even if real values are in the environment,
   so it cannot email anyone. The data lives in the function's memory and
   resets on a cold start; that is the point.
4. Open `https://<your-project>.vercel.app/`, and check that the tour shows
   `demo-admin-do-not-reuse` and that its certificate link returns a PDF.

**A real event.** `DEMO_MODE` must be unset.

1. Create a Neon project and copy its `postgres://` connection string.
2. Locally, run `npx community-agent init --where neon --database-url '<string>'`
   and then `npm run setup`, which creates the tables.
3. Set these in the Vercel project's environment:

   | Variable | Needed for |
   |---|---|
   | `DATABASE_URL` | the Neon connection string. Always. |
   | `COMMUNITY_CONFIG_JSON` | the whole config as JSON. Always: `community.config.js` is gitignored and never reaches the deployment. Set it again whenever the config changes. |
   | `ADMIN_TOKEN` | the organiser's credential. Always. |
   | `BADGE_SECRET` | signs passes and every emailed link (feedback, team, certificate, crew). Its own value, never the admin token. Always. |
   | `MAIL_PROVIDER` and its key | only if you send mail from the deployment. `resend` needs `RESEND_API_KEY`; `smtp` needs `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`. Leave `MAIL_PROVIDER` unset to use `mail.provider` from the config. |
   | `GITHUB_TOKEN`, `GITHUB_ORG` | hackathon team repositories. |
   | `GEMINI_API_KEY` | only if `coach.provider` is `gemini`. |

4. Deploy, then run the email commands (`send`, and `certificates --event <slug> --kind <kind> --send --confirm <N>`) from your
   own machine with the same `DATABASE_URL`, dry run first.

## Three rules the code enforces

**Every send path defaults to a dry run.** `--send` is always explicit. This is
not politeness; the system this came from once told fifty-two teams they had
written no code, and some of them had.

**Sends are idempotent by construction.** Pass `once: { kind, key }` and a
unique index guarantees it goes exactly once, however many times the script
runs. Its predecessor solved this six separate times as six database columns.

**A send counts only when the provider confirms it.** No message id, no ledger
row, and the address comes back in `failed` for the next run. This matters more
than a correct count: a row in the ledger is a promise never to send that
message again, so recording a failure as a success means the person never
receives it — silently, permanently, and with the run reporting success. Its
predecessor printed "9 sent" from a template that never inspected a result,
while all nine had failed.

### Rate limits, and why there are two kinds

A 429 means one of two things and they need opposite responses. A **burst**
limit is "too many this second": it clears in seconds and backing off is right.
A **quota** is "too many today": it clears in hours, retrying cannot help, and
on some providers every attempt while you are over the line pushes the window
further out — 08:57, then 09:24, then later still.

`lib/limits.js` reads the retry time from a header or out of the response body
(some providers put it nowhere else), decides which kind it is, and a quota
**stops the run** and reports when it lifts plus who was never attempted. An
unexplained 429 is assumed to be a burst, deliberately: a burst mistaken for a
quota costs a pause, a quota mistaken for a burst costs the day.

It is shared, not mail's. A model provider rate-limits on the same two axes, so
the coach uses it too — a proposal sweep that retries through a daily cap fails
exactly the way a mail run does, quietly and for hours.

## Configuration

Two files, and they answer different questions.

### `community.config.js` — what your community and its events *are*

The site, mail, and every event with its type and `modules`; for a hackathon,
its tracks, rubric and weights, awards and scan kinds; and the pages people
read. Copy `community.config.example.js` and read it top to bottom: it is
annotated, and every field in it exists because changing that thing used to mean
editing code.

Validation runs at startup and reports **every** problem at once, rather than
one per run — weights that do not sum to 1, a scan `prerequisite` naming a kind
that does not exist, an end date before the start. Fixing six mistakes should
cost one restart, not six.

**`content.pages` is the one section validated differently, on purpose.**
Agenda, questions, code of conduct — each becomes a page at its slug, in one of
three kinds: `qa`, `sections`, `schedule`. An agenda and a run-up timeline are
the same shape, which is why they are not two features.

A mistake there is *not* fatal. Everything else in this file fails at startup
because a wrong scan kind surfaces at 3 AM as a refused badge, and the only safe
moment to find that is before anyone is queuing. Prose is not that: held to the
same standard, a missing heading in the code of conduct would stop the server
booting, so editing the FAQ on the morning of the event could take check-in down
with it. A malformed page is dropped and reported at `/api/content` instead.

Text is rendered as text, never as markup. An event site that injects HTML from
a config file is one bad paste from being a phishing page on its own domain.

### `.env` — the three secrets, and the trap in the middle one

```
DATABASE_URL=postgres://…
ADMIN_TOKEN=…      # full access. One value, in the environment.
BADGE_SECRET=…     # signs badges and feedback links
GEMINI_API_KEY=…   # only for coach.provider = "gemini". Omit and the coach is echo.
```

**`BADGE_SECRET` must not be your `ADMIN_TOKEN`.** Badges are printed once and
live for the whole event. If the signing key is the admin credential, rotating
that credential mid-event invalidates every printed badge — at a desk, with a
queue. The platform refuses an unset secret rather than falling back to
anything.

**Every process that signs must hold the same `BADGE_SECRET` as the server that
verifies.** This is the one that actually bites, because nothing looks wrong: a
script run on a laptop with a *different* secret signs happily, produces
perfectly well-formed signatures, and every link it sends is rejected. It
happened — 256 people received a dead link, and it surfaced when one of them
said so.

So bulk signing is only offered in a checked form:

```js
import { linksFor } from './lib/feedback.js'
import { badgeUrlsFor } from './lib/links.js'

// Both ask the running server whether it agrees with this process, and return
// NOTHING if it does not. The mistake costs one error message instead of an
// apology to everybody.
const links  = await linksFor(site, codes)
const badges = await badgeUrlsFor(site, codes)
```

The server publishes a fingerprint of its key at `/api/signing-key` — an HMAC of
a fixed string, so it identifies the key without revealing it. Unauthenticated
on purpose: a check that needs a credential is a check nobody runs.

## Roadmap

- **1 — core** · config, mail adapter, send ledger ✓
- **2 — the weekend loop** · registration, teams, proposals, review, repos ✓
- **3 — the day** · scanning, stations, meals, ops dashboard ✓
- **4 — judging** · scorecards, per-judge normalisation, awards ✓
- **5 — extras** · milestones, mentor notes, AI coach ✓
- **6 — the surface** · HTTP layer, scanner UI ✓
- **7 — after** · thank-you mail and feedback ✓
- **8 — the screens** · ops, feedback form, feedback summary ✓
- **9 — one web app** · every screen a route; `public/` and the hand-written
  HTML deleted ✓
- **10 — the participant side** · registration, forming and joining a team, a
  team's own page, event content as configuration ✓
- **11 — paper and panels** · judging, badges, table cards, role cards,
  certificates ✓
- **12 — community-agent** · meetups and conferences beside hackathons: events
  in one config, features per event, `init`, `import`, `send`, `status`, local
  PGlite or Neon, a demo seeded for every event type ✓
- **next** · the conference day (talk check-in and ratings, speakers, volunteers
  and crew, certificates, the post-event report) and feedback for every event
  type

## Licence

MIT. See `PRIVACY.md` before deploying: this software processes personal data,
often about students and sometimes about minors.
