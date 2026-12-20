// Missed-scan reports: an attendee says the system missed a scan, and an organiser accepts or
// declines each report on its own.
//
// NOTHING HERE IS ATTENDANCE until a person accepts it. `report` only stores the claim;
// `decide('accepted')` writes a talk_scans row (via 'report', id 'report-<id>') for the talk's own
// hall, stamped at the session's start for an `in` and its end for an `out` (day.js bounds(),
// with what hall managers pressed), so talksAttended counts it like any other check-in. Declining
// writes nothing. The first decision stands; a second is a no-op that returns it.
//
// `report` acknowledges every item (so the phone can drop it from its queue) and tells the phone
// why one was not stored: malformed, id_taken, no_session (unknown, withdrawn or a break),
// out_of_window (from REPORT_OPENS_BEFORE_MIN before the talk to REPORT_CLOSES_AFTER_H after its
// end), already_scanned (the pass already has that scan), already_reported (an open report for
// the same talk and direction exists). Organiser views never carry a name or an email.
import { db } from './db.js'
import { liveMap } from './talks.js'
import { bounds } from './day.js'

export const REPORT_OPENS_BEFORE_MIN = 20
export const REPORT_CLOSES_AFTER_H = 24
export const MAX_NOTE = 300
const ID = /^[\w-]{8,64}$/ // the same id a scan carries
const ACTIONS = ['in', 'out']
const DECISIONS = ['accepted', 'declined']
const MIN = 60_000
const toMs = (v) => (v == null ? null : new Date(v).getTime())
const sessionMs = (s) => ({ key: s.key, hall_key: s.hall_key, kind: s.kind, starts_at: toMs(s.starts_at), ends_at: toMs(s.ends_at) })

/**
 * Stores a batch of reports for one verified pass (`registration` is `{ id, event_slug }`).
 * Each item is `{ id, session, action, note }`, deduplicated by id.
 * @returns {Promise<{ stored: string[], results: { id: string, session_key: string|null, note: string }[] }>}
 *   `stored` is every id the phone may drop; `results` has one entry per distinct id, `ok` when stored.
 */
export async function report(registration, items, { now = Date.now() } = {}) {
  const sql = db()
  const event = registration.event_slug
  const stored = []
  const results = []
  const ack = (id, session_key, note) => { stored.push(id); results.push({ id, session_key, note }) }
  const list = Array.isArray(items) ? items : []
  if (!list.length) return { stored, results }

  const ids = list.map((i) => i?.id).filter((id) => typeof id === 'string' && ID.test(id))
  const have = new Map()
  if (ids.length) for (const r of await sql`select id, registration_id, event_slug, session_key from missed_scans where id = any(${ids})`) have.set(r.id, r)
  const sessions = new Map((await sql`select key, hall_key, kind, starts_at, ends_at from sessions where event_slug = ${event} and status = 'confirmed'`).map((s) => [s.key, sessionMs(s)]))
  const live = await liveMap(event)
  const scanned = new Set((await sql`select session_key, action from talk_scans where event_slug = ${event} and registration_id = ${registration.id} and session_key is not null`).map((r) => `${r.session_key}|${r.action}`))
  const seen = new Set()

  for (const item of list) {
    const id = item?.id
    if (typeof id !== 'string' || !ID.test(id)) {
      if (typeof id === 'string' && id && id.length <= 64) ack(id, null, 'malformed')
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    const key = typeof item.session === 'string' ? item.session : null
    if (have.has(id)) {
      const r = have.get(id)
      if (String(r.registration_id) !== String(registration.id) || r.event_slug !== event) ack(id, null, 'id_taken')
      else ack(id, r.session_key, 'ok')
      continue
    }
    if (!key || !ACTIONS.includes(item.action)) { ack(id, null, 'malformed'); continue }
    const session = sessions.get(key)
    if (!session || session.kind === 'break') { ack(id, key, 'no_session'); continue }
    const b = bounds(session, live[key])
    if (now < Math.min(b.start, session.starts_at) - REPORT_OPENS_BEFORE_MIN * MIN || now > b.end + REPORT_CLOSES_AFTER_H * 60 * MIN) { ack(id, key, 'out_of_window'); continue }
    if (scanned.has(`${key}|${item.action}`)) { ack(id, key, 'already_scanned'); continue }
    const note = (typeof item.note === 'string' ? Array.from(item.note.trim()).slice(0, MAX_NOTE).join('').trim() : '') || null
    const row = await sql`
      insert into missed_scans (id, event_slug, registration_id, session_key, action, note, reported_at)
      values (${id}, ${event}, ${registration.id}, ${key}, ${item.action}, ${note}, ${new Date(now).toISOString()})
      on conflict do nothing returning id`
    ack(id, key, row.length ? 'ok' : 'already_reported')
  }
  return { stored, results }
}

/** One pass's open reports (not yet decided), for the phone: `{ id, session_key, action }[]`. */
export async function openFor(registrationId, eventSlug) {
  return (await db()`
    select id, session_key, action from missed_scans
    where event_slug = ${eventSlug} and registration_id = ${registrationId} and decided_at is null
    order by reported_at, id`).map((r) => ({ id: r.id, session_key: r.session_key, action: r.action }))
}

/**
 * The reports waiting for an organiser, oldest first, and the counts (`open` of `reported`).
 * Carries the talk and the note, never who reported it: the organiser decides from those.
 * @returns {Promise<{ open: number, reported: number, reports: { id: string, session_key: string, title: string, hall: string, action: string, note: string|null, reported_at: number }[] }>}
 */
export async function listOpen(eventSlug) {
  const sql = db()
  const rows = await sql`
    select m.id, m.session_key, m.action, m.note, m.reported_at, m.decided_at, s.title, h.name as hall
    from missed_scans m
    left join sessions s on s.event_slug = m.event_slug and s.key = m.session_key
    left join halls h on h.event_slug = s.event_slug and h.key = s.hall_key
    where m.event_slug = ${eventSlug} order by m.reported_at, m.id`
  const open = rows.filter((r) => !r.decided_at)
  return {
    open: open.length,
    reported: rows.length,
    reports: open.map((r) => ({ id: r.id, session_key: r.session_key, title: r.title ?? r.session_key, hall: r.hall ?? '', action: r.action, note: r.note, reported_at: toMs(r.reported_at) })),
  }
}

/**
 * Accepts or declines one report. `eventSlug` scopes it: another event's id is null. Deciding
 * twice returns the first decision with `first: false` and writes nothing new.
 *
 * Accepting is ONE statement: the decision and its talk_scans row go in together, so a failure can
 * never leave an accepted report with no scan. The row is skipped when the pass already has that
 * scan (a late real scan), and a later call on an accepted report puts back a scan that is missing.
 * Accepting a report whose session is gone throws `no_session` and leaves the report open.
 * @returns {Promise<{ id: string, decision: string, decided_at: number, first: boolean }|null>} null if there is no such report.
 */
export async function decide(id, decision, by, { eventSlug = null, now = Date.now() } = {}) {
  if (!DECISIONS.includes(decision)) throw new Error('decision must be accepted or declined')
  const sql = db()
  const find = async () => (await sql`select * from missed_scans where id = ${id}`).find((r) => !eventSlug || r.event_slug === eventSlug)
  const row = await find()
  if (!row) return null
  const shown = (r, first) => ({ id, decision: r.decision, decided_at: toMs(r.decided_at), first })

  // The hall and the stamp the scan will carry, worked out before the statement.
  let scan = null
  if (decision === 'accepted' || row.decision === 'accepted') {
    const [s] = await sql`select key, hall_key, starts_at, ends_at from sessions where event_slug = ${row.event_slug} and key = ${row.session_key}`
    if (s) {
      const b = bounds(sessionMs(s), (await liveMap(row.event_slug))[s.key])
      scan = { hall: s.hall_key, at: new Date(row.action === 'in' ? b.start : b.end).toISOString() }
    }
  }
  const putScan = async () => sql`
    insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via, note)
    select ${`report-${id}`}::text, ${row.event_slug}::text, ${row.registration_id}::bigint, ${scan.hall}::text, ${row.session_key}::text, ${row.action}::text, ${scan.at}::timestamptz, 'report', 'report'
    where not exists (select 1 from talk_scans where event_slug = ${row.event_slug} and registration_id = ${row.registration_id} and session_key = ${row.session_key} and action = ${row.action})
    on conflict (id) do nothing`

  if (row.decided_at) {
    if (row.decision === 'accepted' && scan) await putScan() // repairs a scan lost after the decision
    return shown(row, false)
  }
  if (decision === 'accepted' && !scan) throw Object.assign(new Error('no_session'), { code: 'no_session' })

  const at = new Date(now).toISOString()
  const won = decision === 'declined'
    ? await sql`
      update missed_scans set decision = 'declined', decided_at = ${at}::timestamptz, decided_by = ${by ?? null}
      where id = ${id} and decided_at is null returning *`
    : await sql`
      with d as (
        update missed_scans set decision = 'accepted', decided_at = ${at}::timestamptz, decided_by = ${by ?? null}
        where id = ${id} and decided_at is null returning *
      ), i as (
        insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via, note)
        select ${`report-${id}`}::text, d.event_slug, d.registration_id, ${scan.hall}::text, d.session_key, d.action, ${scan.at}::timestamptz, 'report', 'report' from d
        where d.decision = 'accepted' and not exists (
          select 1 from talk_scans t where t.registration_id = d.registration_id and t.event_slug = d.event_slug and t.session_key = d.session_key and t.action = d.action)
        on conflict (id) do nothing returning id
      )
      select d.* from d`
  if (!won.length) {
    // Someone decided it between the read and the write: report theirs, and repair if it was an accept.
    const theirs = await find()
    if (theirs.decision === 'accepted' && scan) await putScan()
    return shown(theirs, false)
  }
  return shown(won[0], true)
}
