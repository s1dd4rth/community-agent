// Who a broadcast goes to: one event's registrations, cut one of three ways,
// or the event's speakers or volunteers.
//
// ONE PERSON, ONE MESSAGE. A segment is distinct by lower(email), because
// somebody who registered twice (once as Asha@, once as asha@) is one inbox and
// should hear from us once. The earliest registration stands for the person, so
// the name in the message is the one they gave first — but EVERY registration
// of theirs comes with it: a buyer with three tickets holds three door passes,
// and a message listing only the first left two people at the door with none.
//
// Only confirmed registrations count. Every row is confirmed today; the column
// exists so a waitlist or an unpaid ticket can be added later, and neither of
// those people is "registered" for the purpose of being told to turn up.
//
// SPEAKERS AND VOLUNTEERS are people on file rather than registrations, so their
// rows have no registration ids and no door pass. A speaker is in the segment
// when they have an email and are on at least one confirmed session; every such
// session comes with the row, in start order. A volunteer row carries the crew
// link id of their live hall link, if they have one.
import { db } from './db.js'
import { listSpeakers } from './speakers.js'
import { listAgenda } from './agenda.js'
import { listVolunteers } from './volunteers.js'

export const SEGMENTS = ['registered', 'checked-in', 'not-checked-in', 'speakers', 'volunteers']

/** The event feature that must be on before a segment exists. */
export const SEGMENT_FEATURE = { speakers: 'speakers', volunteers: 'crew' }

/** The tables a segment reads, beyond the registrations ones. */
export const SEGMENT_TABLES = { speakers: ['speakers', 'session_speakers', 'sessions', 'halls'], volunteers: ['volunteers', 'crew_links'] }

/** Segments that read the checkins table, which exists only where check-in is on. */
export const NEEDS_CHECKIN = new Set(['checked-in', 'not-checked-in'])

/**
 * @param {string} eventSlug
 * @param {'registered'|'checked-in'|'not-checked-in'|'speakers'|'volunteers'} name
 * @returns {Promise<{ email: string, name: string, registrationId: string|null, registrationIds: string[], sessions?: object[], crewLinkId?: string|null }[]>}
 *   one row per address, in order of its first registration; registrationIds
 *   is every confirmed registration of that address for the event, oldest first.
 *   Speakers and volunteers have none, and `sessions` (speakers: { title,
 *   starts_at, ends_at, hall_name }, in start order) or `crewLinkId` instead.
 */
export async function segment(eventSlug, name) {
  if (!SEGMENTS.includes(name)) throw new Error(`No segment "${name}". Segments: ${SEGMENTS.join(', ')}`)
  if (name === 'speakers') return (await speakerRows(eventSlug)).withEmail
  if (name === 'volunteers') {
    return (await listVolunteers(eventSlug)).map((v) => ({
      email: v.email, name: v.name, registrationId: null, registrationIds: [], crewLinkId: v.link_live ? v.crew_link_id : null,
    }))
  }
  const sql = db()
  // Everyone first; whether they were checked in is asked separately, so the
  // registered segment never touches a table that may not exist.
  const all = await sql`
    select id, email, name
    from registrations
    where event_slug = ${eventSlug} and status = 'confirmed'
    order by id`
  const byAddress = new Map()
  for (const r of all) {
    const k = r.email.toLowerCase()
    const first = byAddress.get(k)
    if (first) first.ids.push(String(r.id))
    else byAddress.set(k, { ...r, ids: [String(r.id)] })
  }
  const regs = [...byAddress.values()]
  let keep = regs
  if (NEEDS_CHECKIN.has(name)) {
    // A person is checked in when any of their registrations for this event
    // was, so a duplicate row never makes somebody in the room "not checked in".
    const inRoom = await sql`
      select distinct lower(r.email) as email
      from checkins c join registrations r on r.id = c.registration_id
      where c.event_slug = ${eventSlug}`
    const seen = new Set(inRoom.map((r) => r.email))
    keep = regs.filter((r) => seen.has(r.email.toLowerCase()) === (name === 'checked-in'))
  }
  return keep
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((r) => ({ email: r.email, name: r.name, registrationId: String(r.id), registrationIds: r.ids }))
}

/**
 * What the segment is cut from, for "N of M": speakers on a confirmed session
 * (and how many have no email), or every volunteer on file (and how many are
 * withdrawn and so never sent to).
 * Only for speakers and volunteers; the registration segments state their own.
 */
export async function segmentTotal(eventSlug, name) {
  if (name === 'speakers') { const r = await speakerRows(eventSlug); return { total: r.onSession, noEmail: r.noEmail } }
  if (name === 'volunteers') {
    const [{ total, withdrawn }] = await db()`
      select count(*)::int as total, count(*) filter (where status <> 'confirmed')::int as withdrawn
      from volunteers where event_slug = ${eventSlug}`
    return { total, withdrawn }
  }
  throw new Error(`segmentTotal is for speakers and volunteers, not "${name}"`)
}

// Speakers on at least one confirmed session, and of those the ones with an
// address, one row per address (two speaker records sharing an inbox merge).
async function speakerRows(eventSlug) {
  const [speakers, agenda] = await Promise.all([listSpeakers(eventSlug), listAgenda(eventSlug)])
  const hall = new Map(agenda.halls.map((h) => [h.key, h.name]))
  const session = new Map(agenda.sessions.map((s) => [s.key, s]))
  const onSession = speakers
    .map((p) => ({ ...p, sessions: p.sessions.map((k) => session.get(k)).filter(Boolean).sort((a, b) => a.starts_at - b.starts_at || a.key.localeCompare(b.key)) }))
    .filter((p) => p.sessions.length)
  const byAddress = new Map()
  for (const p of onSession) {
    const email = String(p.email || '').trim()
    if (!email) continue
    const mine = p.sessions.map((s) => ({ key: s.key, title: s.title, starts_at: s.starts_at, ends_at: s.ends_at, hall_name: hall.get(s.hall_key) ?? s.hall_key }))
    const have = byAddress.get(email.toLowerCase())
    if (!have) { byAddress.set(email.toLowerCase(), { email, name: p.name, registrationId: null, registrationIds: [], sessions: mine }); continue }
    for (const s of mine) if (!have.sessions.some((x) => x.key === s.key)) have.sessions.push(s)
    have.sessions.sort((a, b) => a.starts_at - b.starts_at || a.key.localeCompare(b.key))
  }
  return { onSession: onSession.length, noEmail: onSession.filter((p) => !String(p.email || '').trim()).length, withEmail: [...byAddress.values()] }
}

/**
 * The name a message opens with: the first word of what they typed.
 *
 * Their capitals are theirs ("McKenzie" stays "McKenzie") except when the
 * whole name was typed in one case, which is a form filled in on a phone rather
 * than a choice: "ARUL KUMAR" and "arul kumar" both become "Arul".
 */
export function firstName(full) {
  const name = String(full ?? '').trim()
  if (!name) return 'there'
  const word = name.split(/\s+/)[0]
  if (name !== name.toUpperCase() && name !== name.toLowerCase()) return word
  return word.toLowerCase().replace(/(^|[-'’])(\p{L})/gu, (_, sep, c) => sep + c.toUpperCase())
}
