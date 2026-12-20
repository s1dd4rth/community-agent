// Turning other people's agendas into the rows lib/agenda.js and lib/speakers.js
// store: a CSV an organiser keeps, or a Sessionize "All" export. Each reader
// returns the same thing,
//
//   { halls, sessions, speakers, warnings, invalid, total, unscheduled }
//
// with sessions in the exact shape agendaFromConfig() makes (plus `speakers`,
// the keys linked to the session), so config, CSV and Sessionize all go through
// one `applyAgenda`. Nothing here touches the database except applyAgenda.
import { parseCsv } from './csv.js'
import { checkEmail } from './email-check.js'
import { zonedInstant, upsertHalls, upsertAgenda, KINDS } from './agenda.js'
import { upsertSpeakers, linkSpeakers } from './speakers.js'

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
const norm = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '')
const squash = (s) => String(s).trim().replace(/\s+/g, ' ')
const realDate = (d) => ISO_DATE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d
const pad = (hhmm) => (hhmm.length === 4 ? `0${hhmm}` : hhmm)

/**
 * Reads the agenda CSV: columns hall, date, start, end, title, kind, speakers,
 * speaker_emails (header names match whatever the case and spacing). Speakers
 * and their emails are `;`-separated, matched by position. A row with a
 * problem is listed in `invalid` and skipped; an email that fails checkEmail
 * is a warning and the speaker is stored without one. Row numbers count data
 * rows from 1.
 */
export function parseAgendaCsv(text, event, { domains } = {}) {
  const rows = parseCsv(text).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [norm(k), v])))
  const out = { halls: [], sessions: [], speakers: [], warnings: [], invalid: [], total: rows.length, unscheduled: 0 }
  const halls = new Map() // slug -> hall
  const people = new Map() // normalised name -> speaker
  const taken = new Set() // speaker keys in use
  const keys = new Set()

  const personKey = (name, row) => {
    const id = squash(name).toLowerCase()
    if (people.has(id)) return people.get(id).key
    const base = slug(name) || null
    if (!base) return null
    let key = base
    for (let n = 2; taken.has(key); n++) key = `${base}-${n}`
    if (key !== base) out.warnings.push(`row ${row}: "${squash(name)}" has the same key as another speaker, so it is stored as ${key}`)
    taken.add(key)
    people.set(id, { key, name: squash(name), email: null, source_row: row })
    return key
  }

  rows.forEach((r, i) => {
    const n = i + 1
    const bad = (why) => out.invalid.push({ row: n, reason: why })
    const hallName = squash(r.hall || '')
    const title = squash(r.title || '')
    const date = (r.date || '').trim() || event.start
    const start = (r.start || '').trim()
    const end = (r.end || '').trim()
    const kind = (r.kind || '').trim().toLowerCase() || 'talk'
    if (!hallName) return bad('no hall')
    if (!title) return bad('no title')
    if (!realDate(date)) return bad(`date ${JSON.stringify(date)} is not like 2027-04-17`)
    if (!HHMM.test(start)) return bad(`start ${JSON.stringify(start)} is not like 09:30`)
    if (!HHMM.test(end)) return bad(`end ${JSON.stringify(end)} is not like 10:15`)
    if (!KINDS.includes(kind)) return bad(`kind ${JSON.stringify(kind)} is not one of ${KINDS.join(', ')}`)
    const [s, e] = [pad(start), pad(end)]
    if (e <= s) return bad(`end ${e} is not after start ${s}`)
    const hallKey = slug(hallName)
    if (!hallKey) return bad(`hall ${JSON.stringify(hallName)} has no letters or digits`)
    const key = `${hallKey}-${date.replaceAll('-', '')}-${s.replace(':', '')}`
    if (keys.has(key)) return bad(`a session already starts in ${hallName} at ${s} on ${date}`)
    keys.add(key)
    if (!halls.has(hallKey)) halls.set(hallKey, { key: hallKey, name: hallName, place: null, position: halls.size })

    const names = (r.speakers || '').split(';').map(squash).filter(Boolean)
    const emails = (r.speakeremails || '').split(';').map((x) => x.trim())
    const linked = []
    names.forEach((name, j) => {
      const k = personKey(name, n)
      if (!k) return out.warnings.push(`row ${n}: speaker ${JSON.stringify(name)} has no letters or digits, so it is skipped`)
      linked.push(k)
      const email = emails[j]
      if (!email) return
      const person = [...people.values()].find((p) => p.key === k)
      const check = checkEmail(email, { domains })
      if (!check.ok) {
        out.warnings.push(`row ${n}: ${email} for ${name} ${check.suggestion ? `looks mistyped (did you mean ${check.suggestion}?)` : 'is not an email address'}, so ${name} is stored without one`)
      } else if (!person.email) person.email = email
    })
    out.sessions.push({
      key, hall_key: hallKey,
      starts_at: zonedInstant(date, s, event.timezone), ends_at: zonedInstant(date, e, event.timezone),
      title, kind, countable: kind !== 'break', speakers: [...new Set(linked)], external_id: null,
    })
  })
  out.halls = [...halls.values()]
  out.speakers = [...people.values()].map(({ source_row: _r, ...p }) => p)
  return out
}

// "2027-03-14T10:00:00" is wall-clock in the event's zone; one that carries an
// offset or Z is an instant already.
function sessionizeTime(value, timeZone) {
  const v = String(value)
  if (/(Z|[+-]\d\d:?\d\d)$/.test(v)) return new Date(v)
  return zonedInstant(v.slice(0, 10), v.slice(11, 16), timeZone)
}

/**
 * Reads Sessionize's `/api/v2/<id>/view/All` JSON. Keys come from Sessionize's
 * ids, never titles: hall `room-<roomId>`, session `sz-<sessionId>`, speaker
 * `sz-<speakerId>`, so a renamed room or retitled talk keeps its key. A
 * service session is a break. A session with no room or no time is
 * unscheduled: skipped and counted.
 */
export function parseSessionize(json, event) {
  const data = typeof json === 'string' ? JSON.parse(json) : json
  const out = { halls: [], sessions: [], speakers: [], warnings: [], invalid: [], total: (data.sessions || []).length, unscheduled: 0 }
  const rooms = new Map((data.rooms || []).map((r, i) => [String(r.id), { key: `room-${r.id}`, name: r.name, place: null, position: r.sort ?? i }]))
  const used = new Set()
  for (const s of data.sessions || []) {
    if (s.roomId == null || !s.startsAt || !s.endsAt) { out.unscheduled++; continue }
    const roomId = String(s.roomId)
    if (!rooms.has(roomId)) rooms.set(roomId, { key: `room-${roomId}`, name: `Room ${roomId}`, place: null, position: rooms.size })
    used.add(roomId)
    const kind = s.isServiceSession ? 'break' : 'talk'
    out.sessions.push({
      key: `sz-${s.id}`, hall_key: `room-${roomId}`,
      starts_at: sessionizeTime(s.startsAt, event.timezone), ends_at: sessionizeTime(s.endsAt, event.timezone),
      title: s.title, kind, countable: kind !== 'break',
      speakers: (s.speakers || []).map((id) => `sz-${id}`), external_id: String(s.id),
    })
  }
  out.halls = [...rooms.values()].filter((h) => used.has(h.key.slice(5))).sort((a, b) => a.position - b.position)
    .map((h, i) => ({ ...h, position: i }))
  for (const p of data.speakers || []) {
    const name = squash(p.fullName || `${p.firstName || ''} ${p.lastName || ''}`)
    if (!name) { out.warnings.push(`speaker ${p.id} has no name in the export, so it is skipped`); continue }
    out.speakers.push({
      key: `sz-${p.id}`, name, email: null, tagline: p.tagLine || null, bio: p.bio || null,
      photo_url: p.profilePicture || null, external_id: String(p.id),
    })
  }
  const known = new Set(out.speakers.map((p) => p.key))
  for (const s of out.sessions) {
    const gone = s.speakers.filter((k) => !known.has(k))
    if (gone.length) out.warnings.push(`session ${s.external_id} "${s.title}" names ${gone.join(', ')} with no speaker record, so no link is made`)
    s.speakers = s.speakers.filter((k) => known.has(k))
  }
  return out
}

/**
 * Writes (or with `dryRun` only counts) a parsed agenda: halls, sessions, and,
 * when `speakers` is true, speakers and their links. With `speakers` false
 * nothing about speakers is touched and `speakers` in the result is null.
 *
 * @returns {Promise<{ halls: object, sessions: object, speakers: object|null, links: number|null }>}
 */
export async function applyAgenda(eventSlug, parsed, { source, dryRun = false, speakers = false }) {
  preflight(parsed)
  const halls = await upsertHalls(eventSlug, parsed.halls, { dryRun })
  const sessions = await upsertAgenda(eventSlug, { halls: [], sessions: parsed.sessions }, { source, dryRun })
  if (!speakers) return { halls, sessions, speakers: null, links: null }
  const people = await upsertSpeakers(eventSlug, parsed.speakers ?? [], { source, dryRun })
  let links = 0
  for (const s of parsed.sessions) {
    links += s.speakers.length
    if (!dryRun) await linkSpeakers(eventSlug, s.key, s.speakers)
  }
  return { halls, sessions, speakers: people, links }
}

// Every row is checked before the first write, so bad input fails with a
// sentence and leaves the tables as they were (there is no transaction to roll
// back to).
function preflight(parsed) {
  const halls = new Set(parsed.halls.map((h) => h.key))
  const people = new Set((parsed.speakers ?? []).map((p) => p.key))
  const bad = (msg) => { throw new Error(`The agenda was not written: ${msg}`) }
  for (const h of parsed.halls) if (!h.key || !h.name) bad(`a hall has no key or name (${JSON.stringify(h.key)})`)
  for (const p of parsed.speakers ?? []) if (!p.key || !p.name) bad(`a speaker has no key or name (${JSON.stringify(p.key)})`)
  for (const s of parsed.sessions) {
    if (!s.key || !s.title) bad(`a session has no key or title (${JSON.stringify(s.key)})`)
    if (!halls.has(s.hall_key)) bad(`session ${s.key} is in hall ${JSON.stringify(s.hall_key)}, which is not in the agenda`)
    if (Number.isNaN(new Date(s.starts_at).getTime()) || Number.isNaN(new Date(s.ends_at).getTime())) bad(`session ${s.key} has a time that is not a time`)
    for (const k of s.speakers ?? []) if (!people.has(k)) bad(`session ${s.key} names speaker ${JSON.stringify(k)}, who is not in the speaker list`)
  }
}
