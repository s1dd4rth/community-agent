// Who a broadcast goes to: one event's registrations, cut one of three ways.
//
// ONE PERSON, ONE MESSAGE. A segment is distinct by lower(email), because
// somebody who registered twice (once as Asha@, once as asha@) is one inbox and
// should hear from us once. The earliest registration stands for the person, so
// the name and the door pass in the message are the ones they made first.
//
// Only confirmed registrations count. Every row is confirmed today; the column
// exists so a waitlist or an unpaid ticket can be added later, and neither of
// those people is "registered" for the purpose of being told to turn up.
import { db } from './db.js'

export const SEGMENTS = ['registered', 'checked-in', 'not-checked-in']

/** Segments that read the checkins table, which exists only where check-in is on. */
export const NEEDS_CHECKIN = new Set(['checked-in', 'not-checked-in'])

/**
 * @param {string} eventSlug
 * @param {'registered'|'checked-in'|'not-checked-in'} name
 * @returns {Promise<{ email: string, name: string, registrationId: string }[]>}
 *   in registration order.
 */
export async function segment(eventSlug, name) {
  if (!SEGMENTS.includes(name)) throw new Error(`No segment "${name}". Segments: ${SEGMENTS.join(', ')}`)
  const sql = db()
  // Everyone first; whether they were checked in is asked separately, so the
  // registered segment never touches a table that may not exist.
  const regs = await sql`
    select distinct on (lower(email)) id, email, name
    from registrations
    where event_slug = ${eventSlug} and status = 'confirmed'
    order by lower(email), id`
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
    .map((r) => ({ email: r.email, name: r.name, registrationId: String(r.id) }))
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
