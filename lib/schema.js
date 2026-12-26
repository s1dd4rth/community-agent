// The Phase 2 model: registration → teams → proposals → review → repos.
//
// THE DECISION THIS SCHEMA ENCODES
//
// `registrations` is an append-only log of what people submitted. It is never
// edited and never treated as the current state of anything. `participants` and
// `teams` are first-class rows, created from that log once and owned by the
// system afterwards.
//
// The system this replaces did the opposite: a sync rebuilt teams and
// participants from registrations on every run. Everything that hurt during its
// one live event traces back to that choice —
//
//   a track set on a team was reverted by the next sync, so every write had to
//     touch three tables to survive
//   moving one person to another team meant editing her registration's team NAME
//   test fixtures were deleted by sync, because they were never in the
//     registration set to begin with
//   teams were keyed on a normalised team name, so three people who spelled
//     their team differently became three teams
//
// Import runs once per registration row, is idempotent, and never deletes.
// Corrections are explicit operations with a reason and an actor, not a
// side-effect of re-running an importer.
//
// DDL lives here and is called from bin/setup.mjs. Never from a request path:
// an `alter table … if not exists` was measured at ~6.3s against Neon in
// production, on the badge-scanning path, with four hundred people queuing.

import { db } from './db.js'
import { FEATURES } from './features.js'
import { enabledAnywhere } from './events.js'
import { ensureMailModel } from './mail/sends.js'

// ── one deployment, many events ─────────────────────────────────────────────
//
// Every table that belongs to an event carries `event_slug text not null
// default ''`, and every uniqueness that used to be global is per event: the
// same team code, the same badge code, the same email, the same scan can exist
// once in EACH event. Child tables reached through team_id carry the column
// too, so a report filters on it without a join.
//
// '' rather than NULL for the same reason as registrations below, and it is
// also exactly what rows written before events existed become when the column
// is added — the one event that database was running.
//
// Upgrading an existing database happens here, in the same idempotent calls:
// add the column, drop the old single-column unique (an index by name, or an
// inline `unique` constraint by its Postgres-generated name) and create the
// per-event one under a NEW name — `create … if not exists` under the old name
// would find the old index and keep it.

/**
 * Every table, whatever the config says. For tests and the demo, which want
 * the whole platform; bin/setup.mjs uses ensureForConfig() instead.
 */
export async function ensureSchema() {
  await ensureCoreSchema()
  await ensureCheckinSchema()
  await ensureTeamsSchema()
  await ensureProposalsSchema()
  await ensureReviewSchema()
  await ensureReposSchema()
}

// The tables every deployment has, whatever its events switch on: the
// registration log, who has opted out of mail, page reads and topic requests.
export async function ensureCoreSchema() {
  const sql = db()

  // ── the log ───────────────────────────────────────────────────────────────
  // Exactly what the form gave us, plus who it was for. Never updated.
  //
  // event_slug is '' rather than NULL when there is no event, and that is not a
  // style choice. A NULL here would repeat the exact bug this column sits next
  // to: `external_id text unique` plus `on conflict (external_id) do nothing`
  // looks like deduplication and is not, because Postgres treats every NULL in
  // a unique index as distinct — so the public form path, which has no
  // external id, never conflicts and records the same person twice. An empty
  // string compares equal to itself and can be grouped, counted and joined on
  // without every query having to remember `is not distinct from`.
  await sql`
    create table if not exists registrations (
      id          bigint generated always as identity primary key,
      external_id text unique,                  -- id from the form provider, if any
      email       text not null,
      name        text not null,
      event_slug  text not null default '',     -- which gathering; '' = the one this instance runs
      payload     jsonb not null default '{}',  -- everything else, unmodified
      source      text not null default 'site',       -- 'site', or the import source's name
      status      text not null default 'confirmed',  -- confirmed; room for pending, waitlisted, paid
      received_at timestamptz not null default now(),
      imported_at timestamptz                   -- set when a participant was made
    )`
  // Added separately so an instance that already has registrations gains the
  // column instead of keeping a table that create-if-not-exists silently left
  // alone. Existing rows become '' — they belong to the one event that
  // instance was running, which is what a single-event deployment means.
  await sql`alter table registrations add column if not exists event_slug text not null default ''`
  await sql`alter table registrations add column if not exists source text not null default 'site'`
  await sql`alter table registrations add column if not exists status text not null default 'confirmed'`
  await sql`create index if not exists registrations_email_idx on registrations (lower(email))`
  // The question every community asks of this table: who is coming to THIS one.
  await sql`create index if not exists registrations_event_idx on registrations (event_slug, received_at desc)`

  // ── who has asked not to be written to ────────────────────────────────────
  //
  // THE TABLE THAT MUST BE CONSULTED BEFORE EVERY SEND. Somebody who has
  // unsubscribed has said one clear thing, and a system that forgets it is not
  // making a mistake, it is ignoring them.
  //
  // Kept here rather than only at the mail provider, because the provider is
  // not the only way this platform sends. A broadcast through a provider
  // honours its own suppression list; a one-off from a script does not, unless
  // something local knows. This is that something.
  await sql`
    create table if not exists mail_optouts (
      email  text primary key,
      source text not null default 'provider',
      note   text,
      at     timestamptz not null default now()
    )`

  // ── how often each public page was read ───────────────────────────────────
  //
  // A ROLLUP, NOT A LOG. One row per path per day, incremented in place, so the
  // table grows with the number of pages and not with traffic — an archive of
  // thirty events costs thirty rows a day whether ten people read it or ten
  // thousand.
  //
  // Nothing here identifies a reader. No address, no session, no fingerprint,
  // not even a count of distinct people: this answers "how often was this page
  // read", which is the question an organiser actually has, and it answers it
  // without collecting anything that would have to appear in a privacy notice.
  await sql`
    create table if not exists page_views (
      day   date not null,
      path  text not null,
      views bigint not null default 0,
      primary key (day, path)
    )`

  // ── what people want the next session to be about ─────────────────────────
  //
  // Deliberately the lightest table here: the topic is the only NOT NULL, and
  // the point is to hear from somebody who is not already an organiser. Every
  // extra required box is a reason for exactly that person to close the tab.
  //
  // No uniqueness constraint, on purpose. Two people asking for the same thing
  // is not a duplicate to collapse — it is the signal the table exists to
  // carry.
  await sql`
    create table if not exists topic_suggestions (
      id          bigint generated always as identity primary key,
      topic       text not null,
      name        text,
      email       text,
      received_at timestamptz not null default now()
    )`
  // Read the same way every time: newest first, because the question is always
  // "what are people asking for lately".
  await sql`create index if not exists topic_suggestions_recent_idx on topic_suggestions (received_at desc)`

}

export async function ensureCheckinSchema() {
  const sql = db()

  // ── check-in at the door ──────────────────────────────────────────────────
  //
  // One row per REGISTRATION, not per person. The hackathon scanner keys on a
  // participant code and allows one check-in per code ever, which is right for
  // a single weekend and wrong for a community: somebody who comes to three
  // evenings has three check-ins. So the unique index is on the registration,
  // and the event travels with the row so a count never needs a join.
  //
  // client_scan_id is the scanner's own id for the attempt, so a desk that was
  // offline and uploads twice records once.
  await sql`
    create table if not exists checkins (
      id              bigint generated always as identity primary key,
      registration_id bigint not null references registrations(id),
      event_slug      text not null,
      desk            text not null,
      manual          boolean not null default false,
      client_scan_id  text,
      checked_in_at   timestamptz not null default now()
    )`
  await sql`create unique index if not exists checkins_once_idx on checkins (registration_id)`
  await sql`create unique index if not exists checkins_client_idx on checkins (client_scan_id) where client_scan_id is not null`
  await sql`create index if not exists checkins_event_idx on checkins (event_slug)`

  // A desk is a code a volunteer types into the door screen once. It can check
  // people in for ONE event and do nothing else — it cannot read the
  // dashboard, and it sees names, not addresses. Switched off, never deleted,
  // so a check-in can always say which desk recorded it.
  await sql`
    create table if not exists checkin_desks (
      id         bigint generated always as identity primary key,
      code       text not null,
      event_slug text not null,
      name       text not null,
      active     boolean not null default true,
      created_at timestamptz not null default now()
    )`
  await sql`alter table checkin_desks drop constraint if exists checkin_desks_code_key`
  await sql`create unique index if not exists checkin_desks_event_code_idx on checkin_desks (event_slug, code)`

}

export async function ensureAgendaSchema() {
  const sql = db()

  // ── the agenda ────────────────────────────────────────────────────────────
  //
  // Halls and sessions per event. Times are instants (timestamptz); config and
  // CSVs are written in the event's wall clock and converted once, in
  // lib/agenda.js. A session is addressed by (event_slug, key), never by title,
  // so a renamed talk keeps its check-ins. `source` and `status` let a call for
  // papers feed the same table later; a session that leaves an import is
  // 'withdrawn', not deleted.
  await sql`
    create table if not exists halls (
      id         bigint generated always as identity primary key,
      event_slug text not null,
      key        text not null,
      name       text not null,
      place      text,
      position   int not null default 0
    )`
  await sql`create unique index if not exists halls_event_key_idx on halls (event_slug, key)`
  await sql`
    create table if not exists sessions (
      id          bigint generated always as identity primary key,
      event_slug  text not null,
      key         text not null,
      hall_key    text not null,
      starts_at   timestamptz not null,
      ends_at     timestamptz not null,
      title       text not null,
      kind        text not null default 'talk',
      countable   boolean not null default true,
      source      text not null default 'config',
      status      text not null default 'confirmed',
      external_id text
    )`
  await sql`create unique index if not exists sessions_event_key_idx on sessions (event_slug, key)`
  await sql`create index if not exists sessions_event_start_idx on sessions (event_slug, starts_at)`
}

export async function ensureTalkSchema() {
  const sql = db()

  // ── talk scans ────────────────────────────────────────────────────────────
  //
  // Stored RAW: what a phone saw, when it says it saw it, with the session it
  // resolved to and a note (ok, early, late, between, clock). Nothing here
  // refuses a scan; attendance is computed from these rows, never written back.
  // The id is the phone's own scan id, so a retry after a timeout stores once.
  await sql`
    create table if not exists talk_scans (
      id              text primary key,
      event_slug      text not null,
      registration_id bigint not null references registrations(id),
      hall_key        text not null,
      session_key     text,
      action          text not null check (action in ('in', 'out')),
      scanned_at      timestamptz not null,
      received_at     timestamptz not null default now(),
      via             text not null check (via in ('pass', 'crew', 'report')),
      note            text
    )`
  await sql`create index if not exists talk_scans_reg_idx on talk_scans (event_slug, registration_id)`
  await sql`create index if not exists talk_scans_session_idx on talk_scans (event_slug, session_key, action)`

  // What hall managers pressed: Start and End stamps, one row per session.
  await sql`
    create table if not exists session_live (
      event_slug  text not null,
      session_key text not null,
      started_at  timestamptz,
      ended_at    timestamptz,
      updated_by  text,
      updated_at  timestamptz not null default now(),
      primary key (event_slug, session_key)
    )`
}

export async function ensureRatingsSchema() {
  const sql = db()

  // One rating per pass per talk. A later rated_at replaces an earlier one
  // (lib/ratings.js); the comment is attendee text and stays out of aggregates.
  await sql`
    create table if not exists talk_ratings (
      event_slug      text not null,
      registration_id bigint not null references registrations(id),
      session_key     text not null,
      stars           int not null check (stars between 1 and 5),
      tags            text[] not null default '{}',
      comment         text,
      rated_at        timestamptz not null,
      received_at     timestamptz not null default now(),
      primary key (event_slug, registration_id, session_key)
    )`
  await sql`create index if not exists talk_ratings_session_idx on talk_ratings (event_slug, session_key)`
}

export async function ensureMissedSchema() {
  const sql = db()

  // A report that the system missed a scan. Nothing here is attendance: only an accepted report
  // writes a talk_scans row (lib/missed.js). `note` is attendee text, capped at 300 characters.
  // One OPEN report per pass, talk and direction; a decided one no longer blocks a new report.
  await sql`
    create table if not exists missed_scans (
      id              text primary key,
      event_slug      text not null,
      registration_id bigint not null references registrations(id),
      session_key     text not null,
      action          text not null check (action in ('in', 'out')),
      note            text,
      reported_at     timestamptz not null default now(),
      decided_at      timestamptz,
      decided_by      text,
      decision        text check (decision in ('accepted', 'declined'))
    )`
  await sql`create unique index if not exists missed_scans_open_idx on missed_scans (event_slug, registration_id, session_key, action) where decided_at is null`
  await sql`create index if not exists missed_scans_event_idx on missed_scans (event_slug, reported_at)`
}

export async function ensureSpeakersSchema() {
  const sql = db()

  // ── speakers ──────────────────────────────────────────────────────────────
  //
  // A speaker is (event_slug, key); the key is a slug of the name (CSV), a
  // Sessionize id, or whatever config calls them. session_speakers is the link
  // to sessions.key, so one person on two sessions is one row and two links, and
  // a co-presented session has two links. Like sessions, a speaker carries
  // `source` and `status` and is withdrawn, never deleted.
  await sql`
    create table if not exists speakers (
      id          bigint generated always as identity primary key,
      event_slug  text not null,
      key         text not null,
      name        text not null,
      email       text,
      tagline     text,
      bio         text,
      photo_url   text,
      source      text not null default 'config',
      status      text not null default 'confirmed',
      external_id text
    )`
  await sql`create unique index if not exists speakers_event_key_idx on speakers (event_slug, key)`
  await sql`
    create table if not exists session_speakers (
      event_slug  text not null,
      session_key text not null,
      speaker_key text not null,
      primary key (event_slug, session_key, speaker_key)
    )`
}

export async function ensureCrewSchema() {
  const sql = db()

  // ── crew links ────────────────────────────────────────────────────────────
  //
  // A crew link is a bearer credential for the hall crew's phone: `<id>.<sig>`,
  // the id random, the signature from lib/badges.js (so a forged id is refused
  // before the table is read). `scope` is a hall key for a hall manager, 'all'
  // for the control role. Revoking stamps revoked_at; nothing is deleted.
  await sql`
    create table if not exists crew_links (
      id         text primary key,
      event_slug text not null,
      role       text not null check (role in ('hall', 'control')),
      scope      text not null,
      label      text,
      created_at timestamptz not null default now(),
      revoked_at timestamptz
    )`
  await sql`create index if not exists crew_links_event_idx on crew_links (event_slug)`

  // Every write a crew link makes (start, end, scan). `detail` holds keys and
  // ids only, never a name or an email.
  await sql`
    create table if not exists crew_log (
      id         bigint generated always as identity primary key,
      event_slug text not null,
      link_id    text not null,
      action     text not null,
      detail     jsonb not null default '{}'::jsonb,
      at         timestamptz not null default now()
    )`
  await sql`create index if not exists crew_log_event_idx on crew_log (event_slug, at)`

  // ── volunteers ────────────────────────────────────────────────────────────
  //
  // The people who run the day, on file so they can be emailed with `send`.
  // One row per address per event. `crew_link_id` is the hall link minted for
  // them on import (null for someone with no hall). Like speakers, a volunteer
  // carries `source` and `status` and is never deleted.
  await sql`
    create table if not exists volunteers (
      id           bigint generated always as identity primary key,
      event_slug   text not null,
      key          text not null,
      name         text not null,
      email        text not null,
      role         text not null default 'volunteer',
      source       text not null default 'csv',
      status       text not null default 'confirmed',
      crew_link_id text
    )`
  await sql`create unique index if not exists volunteers_event_email_idx on volunteers (event_slug, lower(email))`
}

export async function ensureTeamsSchema() {
  const sql = db()

  // ── teams ─────────────────────────────────────────────────────────────────
  // Identity is the CODE, never the name. Two people spelling their team
  // differently is a naming problem, not two teams.
  //
  // CREATED BEFORE participants, and that ordering is load-bearing rather than
  // tidy: participants.team_id references this table, and Postgres will not
  // accept a foreign key to a relation that does not exist yet. It sat the
  // other way round until somebody pointed an empty database at it and
  // ensureSchema died on `relation "teams" does not exist` — a whole platform
  // that could not create its own schema. Nothing caught it because the tests
  // use an injected fake that never executes DDL, and no real event had ever
  // been set up from scratch.
  await sql`
    create table if not exists teams (
      id         bigint generated always as identity primary key,
      event_slug text not null default '',
      code       text not null,
      name       text not null,
      track      text,
      status     text not null default 'forming'
                 check (status in ('forming','submitted','validated','withdrawn')),
      is_fixture boolean not null default false,
      -- What a teammate says across a table so somebody can join. STORED
      -- rather than derived from the team code: a derived one cannot be
      -- changed without changing the code that scans, badges and every
      -- printed artefact depend on, so a leaked code would be permanent.
      join_code  text,
      archived_at timestamptz,
      archived_reason text,
      attributes jsonb not null default '{}',    -- room, table, whatever the event needs
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`
  // For databases created before teams could be formed by participants. Safe
  // here because DDL runs from bin/setup.mjs and never from a request path —
  // see the note at the top of this file about 6.3 seconds and a queue.
  await sql`alter table teams add column if not exists join_code text`
  await sql`alter table teams add column if not exists event_slug text not null default ''`
  await sql`alter table teams drop constraint if exists teams_code_key`
  await sql`alter table teams drop constraint if exists teams_join_code_key`
  await sql`drop index if exists teams_join_code_idx`
  await sql`create unique index if not exists teams_event_code_idx on teams (event_slug, code)`
  await sql`create unique index if not exists teams_event_join_code_idx on teams (event_slug, join_code)`

  // ── people ────────────────────────────────────────────────────────────────
  // One row per human. `code` is what goes on the badge and is stable for life:
  // scans key off it, so it must survive team changes, merges and corrections.
  await sql`
    create table if not exists participants (
      id           bigint generated always as identity primary key,
      event_slug   text not null default '',
      code         text not null,
      email        text not null,
      name         text not null,
      team_id      bigint references teams(id) on delete set null,
      registration_id bigint references registrations(id) on delete set null,
      status       text not null default 'active'
                   check (status in ('active','withdrawn','duplicate')),
      attributes   jsonb not null default '{}',  -- institution, dietary, access needs
      created_at   timestamptz not null default now(),
      updated_at   timestamptz not null default now()
    )`
  await sql`alter table participants add column if not exists event_slug text not null default ''`
  await sql`alter table participants drop constraint if exists participants_code_key`
  await sql`drop index if exists participants_email_idx`
  await sql`create unique index if not exists participants_event_code_idx on participants (event_slug, code)`
  await sql`create unique index if not exists participants_event_email_idx on participants (event_slug, lower(email))`

  // Every change of membership, kept. "Why is she on that team?" is asked more
  // often than anyone expects, and usually while somebody is upset.
  await sql`
    create table if not exists team_events (
      id         bigint generated always as identity primary key,
      event_slug text not null default '',
      team_id    bigint not null references teams(id) on delete cascade,
      participant_id bigint references participants(id) on delete set null,
      action     text not null,                 -- joined | left | moved | archived | restored
      reason     text,
      actor      text,
      at         timestamptz not null default now()
    )`
  await sql`alter table team_events add column if not exists event_slug text not null default ''`
  await sql`create index if not exists team_events_team_idx on team_events (team_id, at desc)`
  await sql`create index if not exists team_events_event_idx on team_events (event_slug, at desc)`

}

export async function ensureProposalsSchema() {
  const sql = db()

  // ── proposals ─────────────────────────────────────────────────────────────
  // Versioned. The previous system stored one row per team and overwrote it, so
  // "what did the reviewer actually read?" was unanswerable — which mattered the
  // day a team's problem statement was swapped after validation.
  await sql`
    create table if not exists proposals (
      id         bigint generated always as identity primary key,
      event_slug text not null default '',
      team_id    bigint not null references teams(id) on delete cascade,
      version    int not null,
      fields     jsonb not null default '{}',   -- problem, users, solution, stack…
      submitted_by text,
      submitted_at timestamptz not null default now()
    )`
  await sql`alter table proposals add column if not exists event_slug text not null default ''`
  await sql`create unique index if not exists proposals_version_idx on proposals (team_id, version)`
  await sql`create index if not exists proposals_event_idx on proposals (event_slug, submitted_at)`

}

export async function ensureReviewSchema() {
  const sql = db()

  // ── review ────────────────────────────────────────────────────────────────
  // Points at the exact proposal version it read.
  await sql`
    create table if not exists reviews (
      id          bigint generated always as identity primary key,
      event_slug  text not null default '',
      team_id     bigint not null references teams(id) on delete cascade,
      proposal_id bigint not null references proposals(id) on delete cascade,
      status      text not null check (status in ('validated','iterate','blocked','pending')),
      checks      jsonb not null default '{}',
      feedback    text,
      reviewer    text,
      at          timestamptz not null default now()
    )`
  await sql`alter table reviews add column if not exists event_slug text not null default ''`
  await sql`create index if not exists reviews_team_idx on reviews (team_id, at desc)`
  await sql`create index if not exists reviews_event_idx on reviews (event_slug, status)`

}

export async function ensureReposSchema() {
  const sql = db()

  // ── repositories ──────────────────────────────────────────────────────────
  await sql`
    create table if not exists repos (
      id         bigint generated always as identity primary key,
      event_slug text not null default '',
      team_id    bigint not null unique references teams(id) on delete cascade,
      provider   text not null default 'github',
      full_name  text not null,
      url        text not null,
      created_at timestamptz not null default now()
    )`
  await sql`alter table repos add column if not exists event_slug text not null default ''`
  await sql`create index if not exists repos_event_idx on repos (event_slug)`
  await sql`
    create table if not exists repo_access (
      id          bigint generated always as identity primary key,
      team_id     bigint not null references teams(id) on delete cascade,
      participant_id bigint references participants(id) on delete cascade,
      handle      text not null,
      state       text not null default 'invited'
                  check (state in ('invited','accepted','failed','removed')),
      checked_at  timestamptz not null default now()
    )`
  await sql`create unique index if not exists repo_access_idx on repo_access (team_id, lower(handle))`
}

// ── the day itself ──────────────────────────────────────────────────────────
// Separate from ensureSchema() because an event can run the weekend loop
// without ever scanning anything, and because this is the schema that must
// never be touched from a request path.
export async function ensureScanSchema() {
  const sql = db()

  // One token per physical desk, not one shared. A token left on a volunteer's
  // phone can then be revoked on its own, and every scan carries the desk it
  // came from — which is the only way to answer "who served this person twice"
  // after an offline spell.
  await sql`
    create table if not exists stations (
      id            bigint generated always as identity primary key,
      event_slug    text not null default '',
      token         text unique not null,             -- a credential: unique everywhere
      name          text not null,
      allowed_kinds text[] not null default '{}',   -- empty = every kind
      active        boolean not null default true,
      created_at    timestamptz not null default now()
    )`
  await sql`alter table stations add column if not exists event_slug text not null default ''`
  await sql`create index if not exists stations_event_idx on stations (event_slug)`

  await sql`
    create table if not exists scans (
      id             bigint generated always as identity primary key,
      event_slug     text not null default '',
      participant_code text not null,
      kind           text not null,
      station        text,
      scanned_at     timestamptz not null default now(),
      client_scan_id text,
      manual         boolean not null default false,
      created_at     timestamptz not null default now()
    )`
  await sql`alter table scans add column if not exists event_slug text not null default ''`
  // THE business rule, enforced by the database rather than by application
  // logic: one participant collects one of each thing, exactly once — per
  // event. This is what makes an offline queue safe to replay — a duplicate
  // simply loses.
  await sql`drop index if exists scans_once_idx`
  await sql`create unique index if not exists scans_event_once_idx on scans (event_slug, participant_code, kind)`
  // Retry safety: a scanner may upload the same queued scan twice after a flaky
  // reconnect, and that must not look like a second person.
  await sql`drop index if exists scans_client_idx`
  await sql`create unique index if not exists scans_event_client_idx on scans (event_slug, client_scan_id)
            where client_scan_id is not null`

  // Rejected attempts are KEPT. After an offline spell you need to know which
  // people two desks both served, and a silently dropped duplicate cannot tell
  // you that. It is also the only evidence that somebody you retired was
  // actually present — they leave a reject row and nothing else.
  await sql`
    create table if not exists scan_rejects (
      id             bigint generated always as identity primary key,
      event_slug     text not null default '',
      participant_code text,
      kind           text,
      station        text,
      reason         text,
      attempted_at   timestamptz,
      created_at     timestamptz not null default now()
    )`
  await sql`alter table scan_rejects add column if not exists event_slug text not null default ''`
  await sql`create index if not exists scan_rejects_event_idx on scan_rejects (event_slug, attempted_at desc)`

  // Gate crossings. Unlike scans this is APPEND-ONLY — a person crosses many
  // times over a weekend. Current presence is the latest row's direction.
  await sql`
    create table if not exists presence_log (
      id             bigint generated always as identity primary key,
      event_slug     text not null default '',
      participant_code text not null,
      direction      text not null check (direction in ('in','out')),
      recorded_by    text,
      at             timestamptz not null default now()
    )`
  await sql`alter table presence_log add column if not exists event_slug text not null default ''`
  await sql`drop index if exists presence_latest_idx`
  await sql`create index if not exists presence_event_latest_idx on presence_log (event_slug, participant_code, at desc)`
}

// ── judging ─────────────────────────────────────────────────────────────────
export async function ensureJudgingSchema() {
  const sql = db()

  // One row per judge, never one per pair. scores is unique on
  // (team, judge, round), so two people sharing a code means the second
  // scorecard silently REPLACES the first — every team ends up with one score
  // instead of two, and it looks like it worked right up until you read the
  // results. The per-judge normalisation collapses at the same time.
  // `email` is not optional in practice, even though the column allows null.
  // The predecessor stored judges as slot names — "Judge 1", "Judge 4" — with a
  // token and nothing else, which was fine for handing out codes on the day and
  // meant that afterwards there was NO WAY TO THANK THEM or to ask where the
  // rubric had failed them. Four people scored 204 cards between them and we
  // could not reach any of them.
  await sql`
    create table if not exists judges (
      id         bigint generated always as identity primary key,
      event_slug text not null default '',
      token      text unique not null,                -- a credential: unique everywhere
      name       text not null,
      email      text,
      panel      text,
      active     boolean not null default true,
      created_at timestamptz not null default now()
    )`
  await sql`alter table judges add column if not exists email text`
  await sql`alter table judges add column if not exists event_slug text not null default ''`
  await sql`create index if not exists judges_event_idx on judges (event_slug)`

  await sql`
    create table if not exists scores (
      id         bigint generated always as identity primary key,
      event_slug text not null default '',
      team_id    bigint not null references teams(id) on delete cascade,
      judge_id   bigint not null references judges(id) on delete cascade,
      round      text not null,
      values     jsonb not null,
      notes      text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`
  // Upsert target: a judge re-scanning a team they already scored loads their
  // own card back for correction rather than adding a duplicate.
  await sql`alter table scores add column if not exists event_slug text not null default ''`
  await sql`create unique index if not exists scores_once_idx on scores (team_id, judge_id, round)`
  await sql`create index if not exists scores_event_idx on scores (event_slug, round)`
}

// ── optional modules ────────────────────────────────────────────────────────
// Each is switched on in config. An event that wants none of them should not
// have the tables, so this is called only for the modules that are enabled.
export async function ensureModuleSchema({ mentorNotes = false, coach = false } = {}) {
  const sql = db()

  if (mentorNotes) {
    await sql`
      create table if not exists mentor_notes (
        id         bigint generated always as identity primary key,
        event_slug text not null default '',
        team_id    bigint not null references teams(id) on delete cascade,
        author     text not null,
        note       text,
        needs_help boolean not null default false,
        points     jsonb,                        -- a recommendation, never a score
        at         timestamptz not null default now()
      )`
    await sql`alter table mentor_notes add column if not exists event_slug text not null default ''`
    await sql`create index if not exists mentor_notes_team_idx on mentor_notes (team_id, at desc)`
    await sql`create index if not exists mentor_notes_event_idx on mentor_notes (event_slug, at desc)`
  }

  if (coach) {
    // A snapshot of exactly what was read. That is what makes the sweep
    // idempotent: once a team is reviewed its snapshot matches its proposal and
    // it drops out of the selection, so re-running costs nothing and cannot
    // double-review or double-email.
    await sql`
      create table if not exists coach_reviews (
        id          bigint generated always as identity primary key,
        event_slug  text not null default '',
        team_id     bigint not null references teams(id) on delete cascade,
        proposal_id bigint references proposals(id) on delete set null,
        iteration   int not null default 1,
        verdict     text,
        feedback    text,
        snapshot    jsonb not null default '{}',
        emailed_at  timestamptz,
        at          timestamptz not null default now()
      )`
    await sql`alter table coach_reviews add column if not exists event_slug text not null default ''`
    await sql`create index if not exists coach_team_idx on coach_reviews (team_id, at desc)`
    await sql`create index if not exists coach_event_idx on coach_reviews (event_slug, at desc)`
  }
}

// ── feedback ────────────────────────────────────────────────────────────────
export async function ensureFeedbackSchema() {
  const sql = db()
  await sql`
    create table if not exists feedback (
      id         bigint generated always as identity primary key,
      event_slug text not null default '',
      subject_key text not null,               -- participant code, or a staff email
      role       text not null default 'participant',
      ratings    jsonb not null default '{}',
      answers    jsonb not null default '{}',
      at         timestamptz not null default now()
    )`
  await sql`alter table feedback add column if not exists event_slug text not null default ''`
  // One response per person per event, replaced rather than duplicated. A
  // unique index rather than a check, so a double-tap on a phone loses instead
  // of writing twice.
  await sql`drop index if exists feedback_once_idx`
  await sql`create unique index if not exists feedback_event_once_idx on feedback (event_slug, subject_key)`
}

// ── what a config needs ─────────────────────────────────────────────────────
//
// A FEATURE SWITCHED OFF IN EVERY EVENT HAS NO TABLES. Each step names the
// feature that pays for it, and runs only when some event switches that feature
// on; the core tables and the mail ledger run always. Ordered by foreign key:
// teams before anything that references a team, proposals before the coach.
//
// Never drops. Switching a feature off later leaves its tables and their rows
// where they are — data is removed on purpose, by a person, never as a side
// effect of editing a config.
const ALWAYS = ['registrations', 'mail_optouts', 'page_views', 'topic_suggestions', 'mail_sends']
const STEPS = [
  ['checkin', ensureCheckinSchema],
  ['agenda', ensureAgendaSchema],
  ['talkCheckin', ensureTalkSchema],
  ['ratings', ensureRatingsSchema],
  ['missedScans', ensureMissedSchema],
  ['speakers', ensureSpeakersSchema],
  ['crew', ensureCrewSchema],
  ['teams', ensureTeamsSchema],
  ['proposals', ensureProposalsSchema],
  ['review', ensureReviewSchema],
  ['repos', ensureReposSchema],
  ['scanKinds', ensureScanSchema],
  ['judging', ensureJudgingSchema],
  ['feedback', ensureFeedbackSchema],
  ['mentorNotes', () => ensureModuleSchema({ mentorNotes: true })],
  ['coach', () => ensureModuleSchema({ coach: true })],
]

/** Creates the tables `config`'s events need. @returns {Promise<string[]>} every table created or already present. */
export async function ensureForConfig(config) {
  await ensureCoreSchema()
  await ensureMailModel()
  const tables = [...ALWAYS]
  for (const [id, ensure] of STEPS) {
    if (!enabledAnywhere(config, id)) continue
    await ensure()
    tables.push(...FEATURES.find((f) => f.id === id).tables)
  }
  return [...new Set(tables)]
}
