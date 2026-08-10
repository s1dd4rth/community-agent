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

export async function ensureSchema() {
  const sql = db()

  // ── the log ───────────────────────────────────────────────────────────────
  // Exactly what the form gave us, plus who it was for. Never updated.
  await sql`
    create table if not exists registrations (
      id          bigint generated always as identity primary key,
      external_id text unique,                  -- id from the form provider, if any
      email       text not null,
      name        text not null,
      payload     jsonb not null default '{}',  -- everything else, unmodified
      received_at timestamptz not null default now(),
      imported_at timestamptz                   -- set when a participant was made
    )`
  await sql`create index if not exists registrations_email_idx on registrations (lower(email))`

  // ── people ────────────────────────────────────────────────────────────────
  // One row per human. `code` is what goes on the badge and is stable for life:
  // scans key off it, so it must survive team changes, merges and corrections.
  await sql`
    create table if not exists participants (
      id           bigint generated always as identity primary key,
      code         text unique not null,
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
  await sql`create unique index if not exists participants_email_idx on participants (lower(email))`

  // ── teams ─────────────────────────────────────────────────────────────────
  // Identity is the CODE, never the name. Two people spelling their team
  // differently is a naming problem, not two teams.
  await sql`
    create table if not exists teams (
      id         bigint generated always as identity primary key,
      code       text unique not null,
      name       text not null,
      track      text,
      status     text not null default 'forming'
                 check (status in ('forming','submitted','validated','withdrawn')),
      is_fixture boolean not null default false,
      archived_at timestamptz,
      archived_reason text,
      attributes jsonb not null default '{}',    -- room, table, whatever the event needs
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`

  // Every change of membership, kept. "Why is she on that team?" is asked more
  // often than anyone expects, and usually while somebody is upset.
  await sql`
    create table if not exists team_events (
      id         bigint generated always as identity primary key,
      team_id    bigint not null references teams(id) on delete cascade,
      participant_id bigint references participants(id) on delete set null,
      action     text not null,                 -- joined | left | moved | archived | restored
      reason     text,
      actor      text,
      at         timestamptz not null default now()
    )`
  await sql`create index if not exists team_events_team_idx on team_events (team_id, at desc)`

  // ── proposals ─────────────────────────────────────────────────────────────
  // Versioned. The previous system stored one row per team and overwrote it, so
  // "what did the reviewer actually read?" was unanswerable — which mattered the
  // day a team's problem statement was swapped after validation.
  await sql`
    create table if not exists proposals (
      id         bigint generated always as identity primary key,
      team_id    bigint not null references teams(id) on delete cascade,
      version    int not null,
      fields     jsonb not null default '{}',   -- problem, users, solution, stack…
      submitted_by text,
      submitted_at timestamptz not null default now()
    )`
  await sql`create unique index if not exists proposals_version_idx on proposals (team_id, version)`

  // ── review ────────────────────────────────────────────────────────────────
  // Points at the exact proposal version it read.
  await sql`
    create table if not exists reviews (
      id          bigint generated always as identity primary key,
      team_id     bigint not null references teams(id) on delete cascade,
      proposal_id bigint not null references proposals(id) on delete cascade,
      status      text not null check (status in ('validated','iterate','blocked','pending')),
      checks      jsonb not null default '{}',
      feedback    text,
      reviewer    text,
      at          timestamptz not null default now()
    )`
  await sql`create index if not exists reviews_team_idx on reviews (team_id, at desc)`

  // ── repositories ──────────────────────────────────────────────────────────
  await sql`
    create table if not exists repos (
      id         bigint generated always as identity primary key,
      team_id    bigint not null unique references teams(id) on delete cascade,
      provider   text not null default 'github',
      full_name  text not null,
      url        text not null,
      created_at timestamptz not null default now()
    )`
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
