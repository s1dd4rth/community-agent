// The things that get printed.
//
// Physical artefacts are the one part of an event with no undo. A badge with
// the wrong signature is four hundred pieces of cardstock that fail at the door,
// found by the queue rather than by you, days later, with nothing to resend.
// So everything here is assembled on the SERVER, from the database, in one
// place — rather than a screen stitching together three fetches and hoping they
// agree about who is coming.
//
// WHY BULK SIGNING IS ALLOWED HERE AND NOWHERE ELSE. links.js refuses to sign a
// list without first asking the running service whether it holds the same key,
// because the failure it exists to prevent is a script on somebody's laptop
// signing with a different secret. That check is meaningless here: this IS the
// running service, so the process signing and the process verifying are the
// same process and cannot disagree. The preflight would be a request to itself.
import { db } from './db.js'
import { sign, isConfigured } from './badges.js'
import { loadConfig } from './config.js'
import { viewFor, requireEventSlug, getEvent } from './events.js'

export class NotSigned extends Error {}

const attr = (row, key) => {
  const a = row?.attributes
  if (!a) return null
  const v = typeof a === 'string' ? JSON.parse(a)?.[key] : a[key]
  return v === undefined || v === null || v === '' ? null : String(v)
}

/**
 * Everyone who needs a badge, with the signature their QR will carry.
 *
 * Printed BEFORE the event, so the population is everyone on a live team — not
 * everyone who has checked in, which is nobody yet.
 */
export async function badges({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  if (!isConfigured()) {
    throw new NotSigned(
      'BADGE_SECRET is not set, so every badge printed would carry a signature the '
      + 'scanner rejects. Nothing has been generated. Set it and try again.')
  }
  const sql = db()
  const rows = await sql`
    select p.code, p.name, p.attributes, t.name as team, t.code as team_code, t.track
    from participants p
    left join teams t on t.id = p.team_id and t.archived_at is null
    where p.event_slug = ${eventSlug} and p.status = 'active'
    order by t.name nulls last, p.name`

  return rows.map((p) => ({
    code: p.code,
    name: p.name,
    // A badge with no team on it is not a mistake worth hiding: somebody
    // registered solo and has not joined one yet, and the person at the desk
    // needs to see that rather than a blank where a team should be.
    team: p.team || null,
    teamCode: p.team_code || null,
    track: p.track || null,
    institution: attr(p, 'institution'),
    sig: sign(p.code),
  }))
}

/**
 * A card for each team's table, so a judge walking the room knows whose table
 * they are standing at without asking.
 */
export async function tents({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const config = await loadConfig().then((c) => viewFor(c, eventSlug, 'print')).catch(() => null)
  const trackName = new Map((config?.tracks || []).map((t) => [t.id, t.label || t.name || t.id]))

  const rows = await sql`
    select t.code, t.name, t.track, t.attributes,
           count(p.id) filter (where p.status = 'active')::int as members
    from teams t
    left join participants p on p.team_id = t.id
    where t.event_slug = ${eventSlug} and t.archived_at is null and t.status <> 'withdrawn'
    group by t.id order by t.code`

  return rows.map((t) => ({
    code: t.code,
    name: t.name,
    track: t.track || null,
    trackLabel: t.track ? (trackName.get(t.track) || t.track) : null,
    table: attr(t, 'table'),
    room: attr(t, 'room'),
    members: t.members,
  }))
}

/**
 * Who has earned a certificate, and who has not.
 *
 * ATTENDANCE, NOT REGISTRATION. A certificate saying somebody took part in an
 * event they never reached is worth less than no certificate — it devalues
 * every other one in the room, and somebody always notices. So the population
 * is people with an arrival on record: a check-in scan, or a door check-in.
 *
 * @returns {{ items: object[], arrival: 'scans'|'checkins'|'untracked', note?: string }}
 *
 * Absentees come back too, marked, rather than being filtered out. A list that
 * silently omits people cannot be checked against anything; a list that shows
 * them greyed can be read by somebody who knows the room and corrected before
 * it is printed.
 */
export const ARRIVAL_NOT_TRACKED = 'Arrival is not tracked for this event (badge scanning and check-in are both off), '
  + 'so everyone on the list is treated as having attended. Check the list against the room before printing.'

export async function certificates({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  // WHERE ARRIVAL IS RECORDED depends on what the event switched on, and a
  // table whose feature is off may not exist at all: reading `scans` on an
  // event without badge scanning was a 500. Badge scans first, then the door's
  // check-ins (matched by registration, or by address for a participant made
  // before the link existed), and otherwise nothing to read — said so, never
  // guessed at.
  const { modules } = getEvent(await loadConfig(), eventSlug)
  const arrival = modules.scanKinds ? 'scans' : modules.checkin ? 'checkins' : 'untracked'
  const rows = arrival === 'scans'
    ? await sql`
      select p.code, p.name, p.attributes, t.name as team,
             (select min(scanned_at) from scans s
               where s.event_slug = p.event_slug and s.participant_code = p.code
                 and s.kind = 'checkin') as arrived
      from participants p
      left join teams t on t.id = p.team_id and t.archived_at is null
      where p.event_slug = ${eventSlug} and p.status = 'active'
      order by p.name`
    : arrival === 'checkins'
      ? await sql`
      select p.code, p.name, p.attributes, t.name as team,
             (select min(c.checked_in_at) from checkins c
               join registrations r on r.id = c.registration_id
               where c.event_slug = p.event_slug
                 and (r.id = p.registration_id or lower(r.email) = lower(p.email))) as arrived
      from participants p
      left join teams t on t.id = p.team_id and t.archived_at is null
      where p.event_slug = ${eventSlug} and p.status = 'active'
      order by p.name`
      : await sql`
      select p.code, p.name, p.attributes, t.name as team, null as arrived
      from participants p
      left join teams t on t.id = p.team_id and t.archived_at is null
      where p.event_slug = ${eventSlug} and p.status = 'active'
      order by p.name`

  const items = rows.map((p) => ({
    code: p.code,
    name: p.name,
    team: p.team || null,
    institution: attr(p, 'institution'),
    attended: arrival === 'untracked' ? true : Boolean(p.arrived),
  }))
  return { items, arrival, ...(arrival === 'untracked' ? { note: ARRIVAL_NOT_TRACKED } : {}) }
}

/**
 * The roles on lanyards. Generic on purpose.
 *
 * The event this came from printed these from a hardcoded list of named
 * organisers and volunteers. Names belong in a database or on a whiteboard, not
 * in a component: the roster changes the morning of, somebody always drops out,
 * and a printed sheet that disagrees with the room is worse than blank cards
 * that anybody can write on.
 */
export const ROLES = [
  { id: 'organiser', label: 'Organiser', note: 'Runs the event. Ask me anything.', hue: '#4285f4' },
  { id: 'mentor', label: 'Mentor', note: 'Here to help you build. Grab me.', hue: '#34a853' },
  { id: 'volunteer', label: 'Volunteer', note: 'Check-in, meals and the floor.', hue: '#fbbc04' },
  { id: 'judge', label: 'Judge', note: 'Scoring at the tables.', hue: '#ea4335' },
]
