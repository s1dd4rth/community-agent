// Importing the registration log into people and teams.
//
// IMPORT, NOT SYNC. Runs once per registration row, is idempotent, and never
// deletes or overwrites anything a human has since changed. Re-running it is
// safe and boring — which is the whole point, because it WILL be re-run, often
// on event morning when somebody registers late.
//
// The predecessor rebuilt everything from registrations on every run, so a
// correction made in the admin tool survived only until the next import. This
// one treats a registration as a fact about the past ("this is what they typed")
// and a participant as a fact about the present ("this is who is coming").
import { db } from './db.js'
import { nextParticipantCode } from './codes.js'
import { requireEventSlug } from './events.js'

/**
 * Record a raw submission. Never updates: a resubmission is a new row.
 *
 * That is the design and it is deliberate — this table is a LOG of what people
 * typed, and rewriting history to tidy a duplicate loses the fact that somebody
 * submitted twice, which is occasionally the interesting part.
 *
 * It does mean this function does NOT deduplicate, whatever the `on conflict`
 * clause below suggests. That clause fires only when an external id is present;
 * with no external id there is nothing to conflict on, because Postgres treats
 * NULLs in a unique index as distinct. A public form has no external id, so a
 * double-click lands twice. Keeping an impatient form from doing that belongs
 * at the route, where the retry actually happens — see `existing()` and
 * routes/roster.js — and not here, where it would mean a log that lies.
 */
export async function record({ email, name, externalId = null, eventSlug = '', payload = {}, source = 'site', status = 'confirmed' }) {
  const sql = db()
  if (!email || !name) throw new Error('registration needs an email and a name')
  const rows = await sql`
    insert into registrations (external_id, email, name, event_slug, payload, source, status)
    values (${externalId}, ${email}, ${name}, ${eventSlug || ''}, ${JSON.stringify(payload)}, ${source}, ${status})
    on conflict (external_id) do nothing
    returning id, email, name, event_slug`
  return rows[0] || null      // null = we already had this external_id
}

/**
 * Has this address already registered for this gathering?
 *
 * The check a public form makes before recording, so a second click returns
 * the first registration instead of creating a twin. Matched on lowercased
 * email, because an address is not case sensitive and somebody typing their
 * own name with a capital on Tuesday is the same person.
 */
export async function existing({ email, eventSlug = '' }) {
  const sql = db()
  const rows = await sql`
    select id, email, name, event_slug, received_at from registrations
    where lower(email) = lower(${email}) and event_slug = ${eventSlug || ''}
    order by received_at limit 1`
  return rows[0] || null
}

/**
 * The most recent registrations, newest first.
 *
 * `id desc` is a tiebreaker, not decoration. Registrations arrive in bursts —
 * an announcement goes out and six land in the same second — and ordering on
 * the timestamp alone leaves those six in whatever order the database feels
 * like, differently on each read. Somebody working down the list would watch
 * it reshuffle under them.
 */
export async function recentRegistrations({ eventSlug = null, limit = 100, checkins = true } = {}) {
  const sql = db()
  const n = Math.min(Number(limit) || 100, 500)
  // With check-in off in every event there is no checkins table to join, so
  // the column comes back null rather than the query failing.
  if (!checkins) {
    return eventSlug
      ? sql`select r.id, r.name, r.email, r.event_slug, r.payload, r.received_at, null::timestamptz as checked_in_at
            from registrations r
            where r.event_slug = ${eventSlug}
            order by r.received_at desc, r.id desc limit ${n}`
      : sql`select r.id, r.name, r.email, r.event_slug, r.payload, r.received_at, null::timestamptz as checked_in_at
            from registrations r
            order by r.received_at desc, r.id desc limit ${n}`
  }
  // The check-in rides along: at most one per registration (a unique index),
  // so the join never multiplies a row.
  return eventSlug
    ? sql`select r.id, r.name, r.email, r.event_slug, r.payload, r.received_at, c.checked_in_at
          from registrations r
          left join checkins c on c.registration_id = r.id
          where r.event_slug = ${eventSlug}
          order by r.received_at desc, r.id desc limit ${n}`
    : sql`select r.id, r.name, r.email, r.event_slug, r.payload, r.received_at, c.checked_in_at
          from registrations r
          left join checkins c on c.registration_id = r.id
          order by r.received_at desc, r.id desc limit ${n}`
}

/** How many people have registered for each gathering. */
export async function countsByEvent() {
  const sql = db()
  return sql`
    select event_slug, count(*)::int as registrations,
           count(distinct lower(email))::int as people
    from registrations group by event_slug order by 2 desc`
}

/**
 * Turn un-imported registrations into participants.
 *
 * Matching is on email, lowercased. Somebody who registers twice becomes one
 * participant, and the second registration is linked, not duplicated — the
 * previous system's headcount went from 458 to 460 overnight because two people
 * had registered weeks apart and a re-sync created them twice.
 */
export async function importPending({ codePrefix = 'T4G', limit = 500, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  // One event's registrations into that event's participants. The same address
  // at two events is two participants — one per event, matched only within it.
  const pending = await sql`
    select id, email, name, payload from registrations
    where event_slug = ${eventSlug} and imported_at is null order by received_at limit ${limit}`

  const result = { created: 0, matched: 0, rows: [] }
  for (const r of pending) {
    const [existing] = await sql`
      select id, code from participants
      where event_slug = ${eventSlug} and lower(email) = lower(${r.email}) limit 1`

    let participant = existing
    if (!existing) {
      const code = await nextParticipantCode(codePrefix)
      const [p] = await sql`
        insert into participants (event_slug, code, email, name, registration_id, attributes)
        values (${eventSlug}, ${code}, ${r.email}, ${r.name}, ${r.id}, ${JSON.stringify(r.payload)})
        returning id, code`
      participant = p
      result.created++
    } else {
      result.matched++
    }
    await sql`update registrations set imported_at = now() where id = ${r.id}`
    result.rows.push({ registration: r.id, participant: participant.code, email: r.email, new: !existing })
  }
  return result
}

/** Registrations that named a team, grouped — the input to team formation. */
export async function proposedTeams({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select lower(trim(payload->>'team_name')) as key,
           min(payload->>'team_name') as name,
           count(*)::int as members,
           array_agg(email order by received_at) as emails
    from registrations
    where event_slug = ${eventSlug}
      and nullif(trim(coalesce(payload->>'team_name','')), '') is not null
    group by 1 order by 3 desc`
}
