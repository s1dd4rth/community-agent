# community-agent: design

Date: 15 December 2026
Owner: Siddarth Kengadaran (GDG Coimbatore)
Status: approved 15 December 2026

## Intent

community-agent is an open-source toolkit for community organisers who run hackathons, conferences
and meetup series. An organiser who finds the repository should be able to clone it, initialise it,
say what they are running, tick the features they need, and get going, without help from the author.

It is operated by a person **and** a coding agent (Claude Code, Codex, Gemini CLI or similar)
working together. The agent drives small, explicit commands; anything that reaches people is a dry
run until a human approves it.

### Why

Two real events proved the parts separately:

- **Tech for Good 2026** (hackathon, 1,031 registrations, 279 teams, 1,877 badge scans) produced
  `buildathon-agent`, a clean-room, config-driven platform for hackathons with an agent operating
  brief (`AGENTS.md`).
- **DevFest Coimbatore 2026** (conference, 843 pass holders, 733 arrived, 19 talks in 3 halls,
  12,000+ scans, 4,096 talk ratings, 728 certificates) produced conference features that
  buildathon-agent lacks: per-talk check-in, ratings, speaker and volunteer flows, a crew app,
  certificates by rule, missed-scan reports and a post-event report. Those were built for one event:
  halls, dates and names are fixed in code, sends are one-off scripts, and it holds attendee data.

community-agent joins them into one product that any organiser can run, so the next organiser does
not rebuild either half under deadline.

### Success

- An organiser with no contact with the author goes from `git clone` to a working, seeded demo of
  their chosen event type in under 15 minutes, and to a live registration page the same day.
- A conference organiser can run the DevFest day end to end with it: registration, passes, door
  and talk check-in, ratings, certificates, and the report.
- An agent following `AGENTS.md` cannot send mail to participants without a human seeing the count,
  subject and one full message first.

## Goals

1. **Initialise by event type and features.** `community-agent init` asks what is being run
   (hackathon, conference, meetup series), the event basics, and which features to enable, with
   sensible defaults per type. It writes the config and `.env`, creates only the tables the enabled
   features need, and opens a seeded demo.
2. **Registration on site by default.** Every event gets its own registration form, attendee
   records and signed passes.
3. **Import from third-party ticketing as an option.** For paid events sold elsewhere (Ticket9,
   Konfhub, Luma, Eventbrite, Razorpay Payment Pages), buyers are imported from a CSV export with a
   column mapping. Everything after registration works the same for imported and on-site attendees.
4. **Conference features**, generalised from DevFest (see "Feature catalogue").
5. **Keep every hackathon feature** buildathon-agent already has.
6. **Agent-operable through plain commands**, so any coding agent can drive it, plus ready-made
   Claude Code skills in the repository.

## Non-goals (first version)

- **Payments.** No money is handled: no checkout, refunds, invoices or GST. Paid events sell through
  a ticketing tool and import the buyers. Registration is designed so a payment feature can be added
  later without reshaping it.
- **Call for papers.** DevFest had one on site; the first version leaves it out. Organisers use
  Sessionize or a form and import accepted speakers and sessions. A later feature.
- **Gallery, live polls, announcements, partner enquiries.** DevFest had these; later features (see "Later" below).
- **Multi-tenant hosting.** Each organiser runs their own copy. There is no shared hosted service.
- **A second database or host.** One stack (below), not adapters for several.

## Anti-goals (failure even if it works)

- Mail reaches people without a human approving the send, or a send is reported as done without
  the provider confirming it.
- Real attendee data from DevFest or Tech for Good ends up in the repository, the demo or the tests.
- A feature that is switched off still shows up: tables, routes, screens or menu items.
- Setup needs the author's help, a paid account, or editing code (as opposed to config).
- A number on a screen without its denominator (for example "41% fed" when everyone entitled ate).

## Constraints

- **Start from buildathon-agent.** New repository `s1dd4rth/community-agent`, created from
  buildathon-agent with its git history kept, so its provenance and tests travel with it. The
  buildathon-agent README is updated to point to community-agent. **Clean break** (decided by the
  owner): nothing running on buildathon-agent needs to keep working, so `hackathon.config.js`
  becomes `community.config.js`, `HACKATHON_CONFIG_JSON` becomes `COMMUNITY_CONFIG_JSON`, the
  package is renamed, and the public demo moves to a community-agent deployment. No compatibility
  layer.
- **Stack (inherited):** Node 22, ES modules, Postgres (Neon serverless in production, PGlite
  in-process for the demo and tests), a React + Vite web app, deployable to Vercel or any Node host.
  `npm test` needs no database and no build.
- **Licence:** MIT, as buildathon-agent.
- **Clean room.** DevFest code may be read for design, but anything ported is rewritten to the
  buildathon-agent module style and generalised; no DevFest data, names, halls or dates.
- **Mail:** providers are pluggable as today (`console` by default, which prints instead of
  sending; SMTP via nodemailer; useSend). Add Resend, which DevFest used.
- **Operating rules:** buildathon-agent's `AGENTS.md` rules carry over unchanged: report only what
  was observed, dry run first, confirm before mail, prefer archive to delete, quote denominators.

## Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Grow buildathon-agent into community-agent; port the conference features in | Starts from code that is already config-driven, tested (about 50 test files) and agent-ready. Conference features must be rewritten from Next.js/D1 into its module style. Production needs Vercel + Neon (both free tiers) or any Node host. | **Chosen** |
| B | Start from the DevFest code (Next.js, Cloudflare Workers, D1) | One free Cloudflare account; proven at 843 people. But it is single-event code (fixed halls, dates, scripts reading private files) and has no hackathon features. More work to generalise than A. | Rejected |
| C | New core with storage and hosting adapters | Most flexible; most work and most likely to stall before anyone can use it. | Rejected |

Registration ownership was also decided: on site by default, third-party import optional (rather
than import-only like DevFest, or own-only like buildathon-agent). Payments: none in the first
version (rather than built-in Razorpay/Stripe).

## How the organiser uses it

```
git clone https://github.com/s1dd4rth/community-agent my-event
cd my-event && npm install
npx community-agent init
```

```
What are you running?   › Conference   (Hackathon · Meetup series)
Name, dates, venue, timezone …
Features (pre-ticked for a conference):
  [x] Registration on site      [ ] Import buyers from ticketing (CSV)
  [x] Passes + door check-in    [x] Talk check-in + ratings
  [x] Speakers                  [x] Volunteers + crew
  [x] Certificates              [ ] Google Developer badges
  [x] Feedback                  [x] Post-event report
Where will it run?      › Try it on this laptop · Vercel + Neon
→ writes community.config.js and .env, creates the tables, opens a seeded demo
```

Or, in Claude Code: "set up community-agent for my conference", and the bundled skill asks the same
questions and runs the same command.

`init` is re-runnable: running it again to tick a new feature adds that feature's tables and config
without touching existing data.

## Decisions on the data model

- **One copy runs a community's whole calendar** (decided by the owner). A deployment holds the
  community site and many events (meetups, a conference, a hackathon), building on the existing
  `site.events` list and `event_slug` scoping. Every event-specific table (registrations, passes,
  halls, sessions, talk scans, ratings, certificates, scan kinds, teams) is keyed by event. Contacts
  and the mailing list are shared across events, so returning attendees and the list carry over.
  `/ops` and `report` take an event; the event type (hackathon, conference, meetup) is a **preset**
  that pre-ticks features for that event, and any mix is allowed (for example a conference with a
  hackathon track). `init` sets up the community and its first event; `community-agent event add`
  adds the next one.
- **One person record per pass** *(builder's call, recorded)*. An attendee is a registration with a
  signed pass, per event. Import makes one registration per ticket row, keyed on the ticketing
  tool's ticket or receipt id (with a suffix for repeated ids, as DevFest's export needed); a buyer
  with several tickets yields several registrations. Hackathon participants link to their
  registration rather than being a second identity, so talk scans, ratings, certificates and
  missed-scan reports all key on the registration.
- **Talk check-in follows DevFest** *(builder's call, recorded)*. The attendee's pass opens a small
  web app (as DevFest's D-Pass did) that scans the hall's QR code to check in and out, and holds
  ratings and the "missed a scan?" form. Crew can also scan an attendee's pass in the crew app as a
  fallback. Ratings are accepted only for talks the person checked in to, so ratings carry a
  denominator (checked-in attendees of that talk).
- **"Try it on this laptop" persists** *(builder's call, recorded)*. Local mode stores PGlite in a
  file under the project, so re-running `init` and a same-day live page keep their data; the
  seeded demo stays in-memory and resets. `init` does not create accounts on Vercel or Neon: it
  writes `.env`, checks the connection when the organiser pastes a `DATABASE_URL`, and prints the
  deploy steps. The 15-minute measure covers the local demo, not deployment.
- **Certificates are configured, not coded** *(builder's call, recorded)*. Config sets the title,
  wording, signatories (name, role, signature image) and an optional background image, per
  certificate kind (participation, volunteer, speaker); one layout renders all kinds.

## Feature catalogue

Features are switched on in config (`modules`), exactly as buildathon-agent's optional modules are
today: each creates its own tables only when enabled, and a disabled feature has no routes, screens
or menu entries.

### Every event type

| Feature | Source |
|---|---|
| Event site and content pages | buildathon-agent `site`, `content` |
| Registration on site, with a signed pass | buildathon-agent `registrations`, `confirm`, `/pass` (extended) |
| Import buyers from a ticketing CSV, with column mapping and re-runnable, idempotent import | DevFest `import-holders` (generalised) |
| Door check-in: desk codes, pass or name lookup, offline queue | buildathon-agent `checkin`, `scanning`, `stations` |
| Guarded mail: dry run, send ledger, quotas, unsubscribe, signed-link check | buildathon-agent `mail`, `links`, `optouts`, `unsubscribe` |
| Feedback form and summary | buildathon-agent `feedback` |
| Organiser dashboard (`/ops`) | buildathon-agent `ops` |
| Post-event report (figures with denominators, generated as Markdown) | new, modelled on the DevFest report |

### Hackathon (already built)

Teams, proposals, review, repositories, judging (with per-judge normalisation), scan kinds such as
meals, milestones, mentor notes, coach, printing (badges, table cards, certificates).

### Conference (new, from DevFest)

| Feature | What it does |
|---|---|
| Halls and sessions | Agenda in config or imported (CSV/Sessionize export): halls, times, speakers |
| Talk check-in | Crew start and end a session; attendees scan in and out per hall; works offline and replays safely; never refuses a scan (shows "early"/"late" instead); a missing check-out closes at the next check-in elsewhere or at the talk's end |
| Talk ratings | Stars plus tags and an optional comment per talk |
| Speakers | Speaker records, welcome and guide emails |
| Volunteers and crew | Volunteer records and welcome; a crew app reached by signed link, with an overrun nudge and a "halls to check" list for organisers |
| Certificates | Participation certificates by a configurable rule (for example "registered at the door, or checked in to any talk", or "N of M talks"), volunteer certificates of appreciation, generated as PDF and emailed |
| Missed-scan reports | An attendee reports a scan the system missed; organisers review and accept |
| Google Developer badges (optional) | Emails the badge links configured for the event |

### Meetup series

Events list and pages (buildathon-agent `site.events` already models this), RSVP using on-site
registration per event, door check-in, feedback.

## How the agent drives it

- **Command line** `community-agent <command>`: `init`, `import`, `send`, `report`, `status`,
  plus the existing `setup`, `mail:test`, `key:check`. Every command that reaches people prints
  what it would do unless given `--send`, and `--send` needs `--confirm <count>` matching the dry
  run's count (the DevFest sender's pattern).
- **`AGENTS.md`** stays the operating brief, extended for the conference features.
- **Claude Code skills** in `.claude/skills/` for the common jobs: set up, import attendees,
  send an email to a segment, run the day, close out the event (certificates, feedback, report).
  They call the same commands; nothing is reachable only through a skill.

## What DevFest taught that must be designed in

- A certificate rule written in minutes fails when the day runs late; count talks, not minutes.
- Phones that refused out-of-window scans silently lost them; never refuse, record and annotate.
- Phones kept an old build all day; the client must notice a new build and reload once.
- A phone that lost storage lost its history; sync returns the server's scans and merges them.
- Typos in registration emails (".con") bounced passes; check addresses at sign-up.
- Crew scanned in the wrong mode (2 check-ins, 259 check-outs at one session); the crew app must make
  mode obvious and nudge when a session overruns.

## Later: left out of the first version

Recorded so they are not lost. Each is a separate feature for after v1. The "keep possible" column
is binding on v1: the first version must not make these harder to add.

| Feature | What DevFest did | Why it waits | v1 must keep possible |
|---|---|---|---|
| Payments | Ticket9 took payment; we imported buyers | Money brings refunds, invoices, GST and provider accounts; the import covers paid events | A registration has a status and a source, so a paid checkout can create the same record |
| Call for papers | On-site form, reviewer scoring, result emails | Sessionize and forms work; import covers accepted talks | Speakers and sessions have a source and status, so a submission can become a speaker |
| Gallery | Album page on the site | A shared Google Photos link does the job | The site has a slot for an album link per event |
| Live polls | Poll on the pass app during talks | Needs real-time handling at peak load | The pass app has a place for per-event extras |
| Announcements | Notices pushed to the pass app | Mail and the site cover most needs | Same slot as polls |
| Partner enquiries | Form for sponsors on the site | Organisers handle sponsors by email | The site config can add a form page later |
| Hosted, multi-community service | Not built | Each organiser runs their own copy | Nothing community-specific is hard-coded |

## Left to the builder

- Command-line framework and prompt library for `init`.
- Exact table design for halls, sessions, talk scans and ratings (in the buildathon-agent schema
  style).
- Certificate PDF generation approach (must run on the chosen host without a headless browser if
  avoidable).
- Port order, provided each feature lands with tests and a demo seed.
