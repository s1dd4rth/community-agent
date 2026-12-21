// Who is eligible for a certificate, computed from what the event recorded.
//
// Nothing is stored: eligibility is a read over registrations, door check-ins
// (checkins), talk scans (talk_scans), volunteers and speakers, so a late
// accepted missed-scan report (lib/missed.js writes a talk_scans row) or a
// withdrawn volunteer changes the answer the next time it is asked.
//
// Participation follows the event's rule (rules.js) over confirmed
// registrations only. Talks are counted by the session_key stored on each scan
// (what people saw on the day), through lib/day.js attendance and
// talksAttended; a warm-up is not countable. Volunteers and speakers take no
// rule: every confirmed one is eligible.
import { db } from '../db.js'
import { loadConfig } from '../config.js'
import { getEvent } from '../events.js'
import { listAgendaMs } from '../agenda.js'
import { liveMap } from '../talks.js'
import { attendance, talksAttended } from '../day.js'
import { parseRule, evaluate, explain } from './rules.js'

const toMs = (v) => (v == null ? null : new Date(v).getTime())

// Every talk scan of the event, by registration, in day.js's shape.
async function scansByRegistration(eventSlug) {
  const rows = await db()`
    select registration_id, session_key, action, scanned_at from talk_scans
    where event_slug = ${eventSlug} order by scanned_at, id`
  const by = new Map()
  for (const r of rows) {
    const list = by.get(String(r.registration_id)) || []
    list.push({ session_key: r.session_key, action: r.action, at: toMs(r.scanned_at) })
    by.set(String(r.registration_id), list)
  }
  return by
}

async function participation(eventSlug, event) {
  const rule = parseRule(event.certificates?.kinds?.participation?.rule, `certificates.kinds.participation.rule`)
  const sql = db()
  const regs = await sql`
    select id, name, email from registrations
    where event_slug = ${eventSlug} and status = 'confirmed' order by id`
  const doorRows = event.modules.checkin
    ? await sql`select registration_id from checkins where event_slug = ${eventSlug}`
    : []
  const door = new Set(doorRows.map((r) => String(r.registration_id)))

  let sessions = []
  let live = {}
  let scans = new Map()
  if (event.modules.talkCheckin) {
    sessions = (await listAgendaMs(eventSlug)).sessions
    live = await liveMap(eventSlug)
    scans = await scansByRegistration(eventSlug)
  }
  const totalTalks = sessions.filter((s) => s.countable).length

  const people = []
  const reasons = {}
  for (const r of regs) {
    const mine = scans.get(String(r.id)) || []
    const talks = talksAttended(attendance(mine, sessions, live), sessions).length
    const facts = { door: door.has(String(r.id)), talks, totalTalks }
    if (evaluate(rule, facts)) people.push({ subject: `reg:${r.id}`, name: r.name, email: r.email, facts })
    else {
      const why = explain(rule, facts)
      reasons[why] = (reasons[why] || 0) + 1
    }
  }
  return { people, considered: regs.length, reasons }
}

async function confirmed(rows, subject) {
  const people = rows.map((r) => ({ subject: subject(r), name: r.name, email: r.email, facts: {} }))
  return { people, considered: people.length, reasons: {} }
}

/**
 * Who earns a certificate of `kind` ('participation', 'volunteer', 'speaker')
 * at one event. `event` defaults to the configured event with that slug.
 *
 * @returns {Promise<{ people: { subject: string, name: string, email: string|null, facts: object }[], considered: number, reasons: Record<string, number> }>}
 *   `considered` is the denominator (confirmed registrations, volunteers or
 *   speakers); `reasons` counts why the rest missed out, by phrase.
 */
export async function eligible(eventSlug, kind, { event } = {}) {
  const ev = event || getEvent(await loadConfig(), eventSlug)
  if (kind === 'participation') return participation(eventSlug, ev)
  const sql = db()
  if (kind === 'volunteer') {
    const rows = await sql`select id, name, email from volunteers where event_slug = ${eventSlug} and status = 'confirmed' order by id`
    return confirmed(rows, (r) => `vol:${r.id}`)
  }
  if (kind === 'speaker') {
    const rows = await sql`select key, name, email from speakers where event_slug = ${eventSlug} and status = 'confirmed' order by name, key`
    return confirmed(rows, (r) => `spk:${r.key}`)
  }
  throw new Error(`Unknown certificate kind "${kind}". Kinds: participation, volunteer, speaker`)
}
