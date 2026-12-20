// Crew links and what a hall crew's phone needs from the server.
//
// A crew link is `/crew?t=<id>.<sig>`: the id is 12 random hex characters, the
// signature `signScoped('crew', id)`. The signature is checked before the table
// is read, and a revoked link is as good as an unknown one. Two roles: `hall`
// (one hall: Start, End, a fallback pass scan) and `control` (read-only: which
// halls need a look).
//
// Everything a crew link writes is logged (crew_log) with keys and ids only,
// never a name or an email.
import { randomBytes } from 'node:crypto'
import { db } from './db.js'
import { signScoped, verifyScoped } from './badges.js'
import { bounds } from './day.js'

export const ROLES = ['hall', 'control']
const ID = /^[0-9a-f]{12}$/
const MIN = 60_000
// An IN scan this long after the talk ended is probably the wrong mode.
export const STALE_IN_MIN = 10

export const linkToken = (id) => `${id}.${signScoped('crew', id)}`
export const linkUrl = (siteUrl, id) => `${String(siteUrl || '').replace(/\/+$/, '')}/crew?t=${linkToken(id)}`

/** Makes a link. `scope` is a hall key for `hall`; `control` is always 'all'. */
export async function createLink({ eventSlug, role, scope, label = null }) {
  if (!ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(', ')}`)
  if (role === 'hall' && !scope) throw new Error('a hall link needs a hall')
  const id = randomBytes(6).toString('hex')
  const rows = await db()`
    insert into crew_links (id, event_slug, role, scope, label)
    values (${id}, ${eventSlug}, ${role}, ${role === 'control' ? 'all' : scope}, ${label})
    returning id, event_slug, role, scope, label, created_at, revoked_at`
  return rows[0]
}

export async function listLinks(eventSlug = null) {
  const sql = db()
  return eventSlug
    ? await sql`select id, event_slug, role, scope, label, created_at, revoked_at from crew_links where event_slug = ${eventSlug} order by created_at, id`
    : await sql`select id, event_slug, role, scope, label, created_at, revoked_at from crew_links order by created_at, id`
}

/** @returns {Promise<boolean>} true when a live link was revoked. */
export async function revokeLink(id) {
  const rows = await db()`update crew_links set revoked_at = now() where id = ${id} and revoked_at is null returning id`
  return rows.length > 0
}

/** The live link a `<id>.<sig>` token names, or null (bad shape, bad signature, unknown, revoked). */
export async function linkFor(token) {
  const dot = String(token || '').indexOf('.')
  if (dot < 1) return null
  const id = token.slice(0, dot)
  if (!ID.test(id) || !verifyScoped('crew', id, token.slice(dot + 1))) return null
  const rows = await db()`select id, event_slug, role, scope, label from crew_links where id = ${id} and revoked_at is null`
  return rows[0] || null
}

/** One row per write. `detail` carries keys and ids, never names or emails. */
export async function logWrite(link, action, detail) {
  await db()`insert into crew_log (event_slug, link_id, action, detail) values (${link.event_slug}, ${link.id}, ${action}, ${JSON.stringify(detail)}::jsonb)`
}

/**
 * The session a hall is "on" at `at`: the one started and not ended; else the
 * first not yet started (or ended) whose slot has not passed, which is the
 * upcoming one, or the one running late to start; else the hall's last. Breaks
 * never count. Sessions are in epoch ms (day.js shape).
 */
export function hallSession(sessions, live, hallKey, at) {
  const inHall = sessions.filter((s) => s.hall_key === hallKey && s.kind !== 'break').sort((a, b) => a.starts_at - b.starts_at)
  const running = inHall.find((s) => live?.[s.key]?.started_at && !live[s.key].ended_at && bounds(s, live[s.key]).end >= at)
  if (running) return running
  const next = inHall.find((s) => !live?.[s.key]?.started_at && !live?.[s.key]?.ended_at && s.ends_at > at)
  return next || inHall[inHall.length - 1] || null
}

/**
 * What a scan in the wrong mode looks like, in words, or null. OUT at a talk that has not
 * started; IN at a talk that ended more than STALE_IN_MIN ago. The scan is stored either way.
 */
export function modeWarning(session, live, action, at) {
  if (!session) return null
  const l = live?.[session.key]
  if (action === 'out' && !l?.started_at) return 'This talk has not started. Did you mean IN?'
  if (action === 'in') {
    const ended = l?.ended_at ?? (l?.started_at ? null : session.ends_at)
    if (ended != null && at > ended + STALE_IN_MIN * MIN) {
      const n = Math.round((at - ended) / MIN)
      return `This talk ended ${n} minutes ago. Did you mean OUT?`
    }
  }
  return null
}

/** Per session `{ in, out, registered }`: distinct passes with an in / out scan, over the event's confirmed registrations. */
export async function countsFor(eventSlug, sessionKeys, { scansOn = true } = {}) {
  const sql = db()
  const registered = (await sql`select count(*)::int as n from registrations where event_slug = ${eventSlug} and status = 'confirmed'`)[0].n
  const counts = Object.fromEntries(sessionKeys.map((k) => [k, { in: 0, out: 0, registered }]))
  if (!scansOn) return counts
  const rows = await sql`
    select s.session_key, s.action, count(distinct s.registration_id)::int as n
    from talk_scans s join registrations r on r.id = s.registration_id
    where s.event_slug = ${eventSlug} and s.session_key is not null and r.status = 'confirmed'
    group by s.session_key, s.action`
  for (const r of rows) if (counts[r.session_key]) counts[r.session_key][r.action] = r.n
  return counts
}

/** hallsToCheck rows in the shape the app shows: who, what, and how many minutes. */
export function checkRows(rows, now) {
  return rows.map(({ hall, session, reason }) => ({
    hall: { key: hall.key, name: hall.name },
    session: { key: session.key, title: session.title ?? session.key, starts_at: session.starts_at, ends_at: session.ends_at },
    reason,
    minutes: Math.max(0, Math.round((now - (reason === 'not-started' ? session.starts_at : session.ends_at)) / MIN)),
  }))
}
