// Talk scans: signed hall codes, the raw scan store, and the hall managers'
// Start/End stamps.
//
// A hall code is printed on a poster at a hall door: CA1.<event>.<hall>.<in|out>.<sig>.
// The signature is a scoped HMAC (lib/badges.js) cut to 10 hex characters, so a
// poster QR cannot be forged for a hall or event that was never printed, and
// cannot be mistaken for a badge or a team link.
//
// NEVER REFUSE A SCAN. A scan with a valid pass and a valid hall code is stored
// whatever the time; the reply carries a note (ok, early, late, between, clock)
// and never an error. Only things that are not scans at all (a malformed item,
// a forged or foreign code, a hall the agenda does not have) are dropped, and
// even those are ACKNOWLEDGED so a phone's queue cannot jam on them.
//
// A scan's session is fixed when the scan is stored (resolved on the way in with day.js and kept
// in the row); a later agenda change does not move it. Attendance is computed from those stored
// rows. Whether certificates re-resolve a scan from its hall_key and scanned_at is Plan 3's call.
import { timingSafeEqual } from 'node:crypto'
import { db } from './db.js'
import { signScoped } from './badges.js'
import { listAgenda } from './agenda.js'
import { sessionAt, CLOCK_SLACK_MS } from './day.js'

export const MAX_SCANS_PER_PASS = 400
const ID = /^[\w-]{8,64}$/
const ACTIONS = ['in', 'out']
const VIAS = ['pass', 'crew', 'report']
const SIG_LEN = 10
const MIN_AT = Date.UTC(2000, 0, 1)

const hallSig = (eventSlug, hallKey, action) => signScoped('hall', `${eventSlug}.${hallKey}.${action}`).slice(0, SIG_LEN)

/** The text a hall poster's QR carries. */
export function hallCode(eventSlug, hallKey, action) {
  if (!ACTIONS.includes(action)) throw new Error(`hall code action must be in or out, got ${action}`)
  for (const part of [eventSlug, hallKey]) {
    if (!part || String(part).includes('.')) throw new Error(`hall code parts cannot be empty or contain a dot: ${part}`)
  }
  return `CA1.${eventSlug}.${hallKey}.${action}.${hallSig(eventSlug, hallKey, action)}`
}

/**
 * Reads a hall code, or a URL carrying one as `?h=`. Null when it is not one or
 * its signature does not match.
 * @returns {{ eventSlug: string, hallKey: string, action: 'in'|'out' } | null}
 */
export function readHallCode(raw) {
  let text = String(raw ?? '').trim()
  if (/^https?:\/\//i.test(text)) {
    try { text = new URL(text).searchParams.get('h') ?? '' } catch { return null }
  }
  const parts = text.split('.')
  if (parts.length !== 5 || parts[0] !== 'CA1') return null
  const [, eventSlug, hallKey, action, sig] = parts
  if (!eventSlug || !hallKey || !ACTIONS.includes(action)) return null
  const want = Buffer.from(hallSig(eventSlug, hallKey, action))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  return { eventSlug, hallKey, action }
}

const toMs = (v) => (v == null ? null : new Date(v).getTime())
const agendaMs = (a) => ({
  halls: a.halls,
  sessions: a.sessions.map((s) => ({ key: s.key, hall_key: s.hall_key, starts_at: toMs(s.starts_at), ends_at: toMs(s.ends_at), countable: s.countable, kind: s.kind })),
})

/** The scan's time as epoch ms, or null when it is not a time. */
function atMs(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : Date.parse(v)
  // Postgres rejects instants outside its range, which would fail the whole batch: anything
  // before 2000 or beyond the Date range is malformed. A future time is clamped by the caller.
  return Number.isFinite(n) && n >= MIN_AT && n < 8.64e15 ? n : null
}

/**
 * Stores a batch of scans for one verified pass. `registration` is `{ id, event_slug }`.
 * Only items carrying a valid signed hall `code` are stored; an item without one is acknowledged as
 * `unsigned`, so a pass holder cannot check in to a talk from home. Only the server may pass
 * `{ via: 'crew', trustedHall }` (a crew link scoped to one hall): then an unsigned item is stored
 * in `trustedHall`, whatever hall it names, and supplies only its `action`. `via` is never read
 * from an item.
 * The 400 cap is approximate under concurrent syncs (count, then insert).
 * Idempotent on the scan id. Returns `stored` (every acknowledged id, dropped or kept, so
 * the phone clears its queue) and `results` (what each one resolved to).
 *
 * @returns {Promise<{ stored: string[], results: { id: string, session_key: string|null, note: string }[] }>}
 */
export async function recordScans(registration, items, { via = 'pass', trustedHall = null, now = Date.now() } = {}) {
  if (!VIAS.includes(via)) throw new Error(`unknown scan source: ${via}`)
  const sql = db()
  const event = registration.event_slug
  const stored = []
  const results = []
  const ack = (id, session_key, note) => { stored.push(id); results.push({ id, session_key, note }) }

  const list = Array.isArray(items) ? items : []
  const ids = list.map((i) => i?.id).filter((id) => typeof id === 'string' && ID.test(id))
  const have = new Map()
  if (ids.length) {
    for (const r of await sql`select id, registration_id, event_slug, session_key, note from talk_scans where id = any(${ids})`) have.set(r.id, r)
  }
  const { halls, sessions } = agendaMs(await listAgenda(event))
  const live = await liveMap(event)
  const hallKeys = new Set(halls.map((h) => h.key))
  let count = (await sql`select count(*)::int as n from talk_scans where event_slug = ${event} and registration_id = ${registration.id}`)[0].n
  const seen = new Set()

  for (const item of list) {
    const id = item?.id
    if (typeof id !== 'string' || !ID.test(id)) {
      // No usable id to acknowledge by; a phone drops queue entries by id, so a string id still goes back.
      if (typeof id === 'string' && id && id.length <= 64) ack(id, null, 'malformed')
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    if (have.has(id)) {
      const r = have.get(id)
      // Someone else's scan id: say nothing about that row.
      if (String(r.registration_id) !== String(registration.id) || r.event_slug !== event) ack(id, null, 'id_taken')
      else ack(id, r.session_key, r.note)
      continue
    }

    let hallKey, action
    if (item.code != null) {
      const c = readHallCode(item.code)
      if (!c) { ack(id, null, 'bad_code'); continue }
      if (c.eventSlug !== event) { ack(id, null, 'wrong_event'); continue }
      ;({ hallKey, action } = c)
    } else if (via === 'crew' && trustedHall) {
      hallKey = trustedHall
      action = item.action
    } else {
      ack(id, null, 'unsigned')
      continue
    }
    if (typeof hallKey !== 'string' || !hallKey || !ACTIONS.includes(action)) { ack(id, null, 'malformed'); continue }
    let at = atMs(item.at)
    if (at == null) { ack(id, null, 'malformed'); continue }
    if (!hallKeys.has(hallKey)) { ack(id, null, 'unknown_hall'); continue }
    if (count >= MAX_SCANS_PER_PASS) { ack(id, null, 'limit'); continue }

    let clamped = false
    if (at > now + CLOCK_SLACK_MS) { at = now; clamped = true }
    const r = sessionAt(sessions, live, hallKey, at, action)
    let note = r.note
    // Before this hall's first talk is early, not "between": the doors are not between anything yet.
    if (!r.session) note = 'no_session'
    else if (note === 'between') {
      const first = sessions.filter((s) => s.hall_key === hallKey && s.kind !== 'break').reduce((m, s) => Math.min(m, s.starts_at), Infinity)
      if (at < first) note = 'early'
    }
    if (clamped) note = 'clock'
    const sessionKey = r.session?.key ?? null
    const row = await sql`
      insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via, note)
      values (${id}, ${event}, ${registration.id}, ${hallKey}, ${sessionKey}, ${action}, ${new Date(at).toISOString()}, ${via}, ${note})
      on conflict (id) do nothing returning id`
    if (row.length) count++
    ack(id, sessionKey, note)
  }
  return { stored, results }
}

/** Every scan one pass has made at one event, oldest first. */
export async function scansFor(registrationId, eventSlug) {
  const rows = await db()`
    select id, hall_key, session_key, action, scanned_at, received_at, via, note
    from talk_scans where event_slug = ${eventSlug} and registration_id = ${registrationId}
    order by scanned_at, id`
  return rows.map((r) => ({ ...r, scanned_at: toMs(r.scanned_at), received_at: toMs(r.received_at) }))
}

const liveRow = (r) => ({ event_slug: r.event_slug, session_key: r.session_key, started_at: toMs(r.started_at), ended_at: toMs(r.ended_at), updated_by: r.updated_by, updated_at: toMs(r.updated_at) })

/** What hall managers pressed, as `{ [sessionKey]: { started_at, ended_at } }` in epoch ms. */
export async function liveMap(eventSlug) {
  const rows = await db()`select session_key, started_at, ended_at from session_live where event_slug = ${eventSlug}`
  return Object.fromEntries(rows.map((r) => [r.session_key, { started_at: toMs(r.started_at), ended_at: toMs(r.ended_at) }]))
}

/**
 * A hall manager presses Start or End. Start stamps `now` (and clears an earlier End, so a
 * mistaken End can be undone by pressing Start again). End stamps `now`; a session never
 * started gets its scheduled start as its start, so it has a real length.
 * @returns {Promise<{ event_slug: string, session_key: string, started_at: number|null, ended_at: number|null, updated_by: string, updated_at: number }>}
 */
export async function setLive(eventSlug, sessionKey, { start, end } = {}, by = null, { now = Date.now() } = {}) {
  if (!start === !end) throw new Error('setLive needs exactly one of start or end')
  const sql = db()
  const session = (await listAgenda(eventSlug)).sessions.find((s) => s.key === sessionKey)
  if (!session) throw new Error(`no session ${sessionKey} in ${eventSlug}`)
  const at = new Date(now).toISOString()
  const rows = start
    ? await sql`
        insert into session_live (event_slug, session_key, started_at, ended_at, updated_by, updated_at)
        values (${eventSlug}, ${sessionKey}, ${at}, null, ${by}, ${at})
        on conflict (event_slug, session_key) do update
          set started_at = excluded.started_at, ended_at = null, updated_by = excluded.updated_by, updated_at = excluded.updated_at
        returning *`
    : await sql`
        insert into session_live (event_slug, session_key, started_at, ended_at, updated_by, updated_at)
        values (${eventSlug}, ${sessionKey}, ${new Date(session.starts_at).toISOString()}, ${at}, ${by}, ${at})
        on conflict (event_slug, session_key) do update
          set started_at = coalesce(session_live.started_at, excluded.started_at), ended_at = excluded.ended_at,
              updated_by = excluded.updated_by, updated_at = excluded.updated_at
        returning *`
  return liveRow(rows[0])
}
