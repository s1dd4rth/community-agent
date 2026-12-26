// The agenda: an event's halls and the sessions held in them.
//
// WRITTEN DOWN IN WALL-CLOCK TIME, STORED AS INSTANTS. An organiser writes
// "09:30" and means half past nine where the event is, so config and CSVs speak
// in the event's own timezone and this module is the one place that turns that
// into a `timestamptz`. Everything after it (scans, the day app, reports)
// compares instants and never has to ask what zone anybody meant.
//
// NEVER DELETES. A session that disappears from a re-import may already have
// check-ins and ratings hanging off its key, so it is set to `withdrawn` and
// named, and a person decides what that means. `listAgenda` shows confirmed
// sessions only; the rows stay.
import { db } from './db.js'
import { applyAgenda } from './agenda-import.js'
import { checkEmail } from './email-check.js'

export const KINDS = ['talk', 'keynote', 'workshop', 'break']

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** A YYYY-MM-DD that is a day on the calendar (not 2027-02-30, 2027-13-01 or 2027-00-10). */
export function isRealDate(d) {
  if (typeof d !== 'string' || !ISO_DATE.test(d)) return false
  const [y, m, day] = d.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, day))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day
}
const isStr = (v) => typeof v === 'string' && v.trim().length > 0

// The zone's offset from UTC at an instant, in ms, by asking Intl what the
// wall clock reads there. Correct across DST because Intl knows the rules.
function offsetAt(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms))
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]))
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

/**
 * The instant a wall-clock time is, in a zone. A time that does not exist (the
 * hour a spring-forward skips) resolves forward, to the same instant as the
 * clock after the change; an ambiguous one (the hour that repeats in autumn)
 * takes the later occurrence, the standard-time one. Throws on a malformed date, time or zone.
 */
export function zonedInstant(date, hhmm, timeZone) {
  const d = ISO_DATE.exec(date || '')
  const t = HHMM.exec(hhmm || '')
  if (!d || !t) throw new Error(`zonedInstant: expected YYYY-MM-DD and HH:MM, got ${JSON.stringify(date)} ${JSON.stringify(hhmm)}`)
  const [y, mo, da] = date.split('-').map(Number)
  const naive = Date.UTC(y, mo - 1, da, Number(t[1]), Number(t[2]))
  const first = offsetAt(naive, timeZone)
  let instant = naive - first
  const second = offsetAt(instant, timeZone)
  if (second !== first) instant = naive - second
  return new Date(instant)
}

const compact = (date, hhmm) => `${date.replaceAll('-', '')}-${hhmm.replace(':', '')}`

/**
 * Problems with an event's `agenda` block, as lines naming the path, and the
 * block's gentler warnings. An array is the public running order the event page
 * prints, not this block, and is left to lib/site.js.
 *
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkAgenda(event, at) {
  const errors = []
  const warnings = []
  const block = event?.agenda
  if (block === undefined || Array.isArray(block)) return { errors, warnings }
  if (!block || typeof block !== 'object') {
    errors.push(`  ${at}.agenda: expected { halls, sessions }, or a list of { at, title } for the event page, got ${JSON.stringify(block)}`)
    return { errors, warnings }
  }
  const bad = (path, msg) => errors.push(`  ${at}.agenda.${path}: ${msg}`)

  const halls = new Set()
  if (!Array.isArray(block.halls) || !block.halls.length) bad('halls', 'expected a non-empty array of { key, name, place? }')
  else {
    block.halls.forEach((h, i) => {
      if (!isStr(h?.key) || !KEY.test(h.key)) bad(`halls[${i}].key`, `expected a short slug like "main", got ${JSON.stringify(h?.key)}`)
      else if (halls.has(h.key)) bad(`halls[${i}].key`, `expected a key no other hall has, got ${JSON.stringify(h.key)}`)
      else halls.add(h.key)
      if (!isStr(h?.name)) bad(`halls[${i}].name`, `expected the name people see, got ${JSON.stringify(h?.name)}`)
      if (h?.place !== undefined && !isStr(h.place)) bad(`halls[${i}].place`, `expected where it is, or omit it, got ${JSON.stringify(h.place)}`)
    })
  }

  // The people, by key. Sessions name them by key and every key must be here.
  const people = new Set()
  if (block.speakers !== undefined && !Array.isArray(block.speakers)) bad('speakers', 'expected an array of { key, name, email?, tagline?, bio?, photo_url? }')
  else {
    ;(block.speakers || []).forEach((p, i) => {
      if (!isStr(p?.key) || !KEY.test(p.key)) bad(`speakers[${i}].key`, `expected a short slug like "asha-rao", got ${JSON.stringify(p?.key)}`)
      else if (people.has(p.key)) bad(`speakers[${i}].key`, `expected a key no other speaker has, got ${JSON.stringify(p.key)}`)
      else people.add(p.key)
      if (!isStr(p?.name)) bad(`speakers[${i}].name`, `expected the name people see, got ${JSON.stringify(p?.name)}`)
      for (const f of ['tagline', 'bio', 'photo_url']) {
        if (p?.[f] !== undefined && !isStr(p[f])) bad(`speakers[${i}].${f}`, `expected text, or omit it, got ${JSON.stringify(p[f])}`)
      }
      if (p?.email !== undefined) {
        const check = isStr(p.email) ? checkEmail(p.email) : { ok: false, reason: 'syntax' }
        if (!check.ok) bad(`speakers[${i}].email`, `${JSON.stringify(p.email)} ${check.suggestion ? `looks mistyped, did you mean ${check.suggestion}?` : 'is not an email address'}`)
      }
    })
  }

  if (block.sessions !== undefined && !Array.isArray(block.sessions)) {
    bad('sessions', 'expected an array of sessions')
    return { errors, warnings }
  }
  const keys = new Set()
  ;(block.sessions || []).forEach((s, i) => {
    const p = `sessions[${i}]`
    if (!s || typeof s !== 'object') return bad(p, 'expected a session object')
    if (!isStr(s.hall) || !halls.has(s.hall)) {
      bad(`${p}.hall`, `no hall ${JSON.stringify(s.hall)}${halls.size ? ` (halls: ${[...halls].join(', ')})` : ''}`)
    }
    let date = event.start
    if (s.date !== undefined) {
      if (!isStr(s.date) || !isRealDate(s.date)) {
        bad(`${p}.date`, `expected a date like "2027-04-17", or omit it for the event's start, got ${JSON.stringify(s.date)}`)
        date = null
      } else date = s.date
    }
    const startOk = isStr(s.start) && HHMM.test(s.start)
    const endOk = isStr(s.end) && HHMM.test(s.end)
    if (!startOk) bad(`${p}.start`, `expected a time like "09:30", got ${JSON.stringify(s.start)}`)
    if (!endOk) bad(`${p}.end`, `expected a time like "10:15", got ${JSON.stringify(s.end)}`)
    if (startOk && endOk && s.end <= s.start) bad(`${p}.end`, `expected a time after start ${s.start}, got ${JSON.stringify(s.end)}`)
    if (!isStr(s.title)) bad(`${p}.title`, `expected the title people see, got ${JSON.stringify(s.title)}`)
    if (s.kind !== undefined && !KINDS.includes(s.kind)) bad(`${p}.kind`, `expected one of ${KINDS.join(' | ')}, got ${JSON.stringify(s.kind)}`)
    if (s.countable !== undefined && typeof s.countable !== 'boolean') bad(`${p}.countable`, `expected true or false, got ${JSON.stringify(s.countable)}`)
    if (s.speakers !== undefined && (!Array.isArray(s.speakers) || s.speakers.some((k) => !isStr(k)))) {
      bad(`${p}.speakers`, 'expected an array of speaker keys')
    } else {
      ;(s.speakers || []).forEach((k, j) => { if (!people.has(k)) bad(`${p}.speakers[${j}]`, `no speaker ${JSON.stringify(k)}${people.size ? ` (speakers: ${[...people].join(', ')})` : ''}`) })
    }
    if (s.key !== undefined && (!isStr(s.key) || !KEY.test(s.key))) bad(`${p}.key`, `expected a slug, got ${JSON.stringify(s.key)}`)
    if (s.kind === 'break' && s.countable === true) {
      warnings.push(`${at}.agenda.${p}: a break is never countable; "${s.title}" is stored with countable: false`)
    }
    const key = isStr(s.key) ? s.key : (isStr(s.hall) && date && startOk ? `${s.hall}-${compact(date, s.start)}` : null)
    if (key) {
      if (keys.has(key)) bad(`${p}.key`, `expected a key no other session has, got ${JSON.stringify(key)}`)
      keys.add(key)
    }
  })
  return { errors, warnings }
}

/**
 * The event's agenda block as rows ready to upsert: instants for times, keys
 * filled in, `countable` forced off for a break. The event must carry its
 * `timezone` (listEvents() sets it) and a valid block.
 *
 * @returns {{ halls: object[], sessions: object[], speakers: object[], warnings: string[] }}
 */
export function agendaFromConfig(event) {
  const block = event?.agenda
  if (!block || typeof block !== 'object' || Array.isArray(block)) return { halls: [], sessions: [], warnings: [] }
  if (!isStr(event.timezone)) throw new Error(`agendaFromConfig: event "${event.slug}" has no timezone`)
  const { errors, warnings } = checkAgenda(event, `events[${event.slug}]`)
  if (errors.length) throw new Error(`agenda is not valid:\n${errors.join('\n')}\n`)
  const halls = block.halls.map((h, i) => ({ key: h.key, name: h.name, place: h.place ?? null, position: i }))
  const sessions = (block.sessions || []).map((s) => {
    const date = s.date ?? event.start
    const kind = s.kind ?? 'talk'
    return {
      key: s.key ?? `${s.hall}-${compact(date, s.start)}`,
      hall_key: s.hall,
      starts_at: zonedInstant(date, s.start, event.timezone),
      ends_at: zonedInstant(date, s.end, event.timezone),
      title: s.title,
      kind,
      countable: kind === 'break' ? false : s.countable ?? true,
      speakers: s.speakers ?? [],
      external_id: null,
    }
  })
  const speakers = (block.speakers || []).map((p) => ({
    key: p.key, name: p.name, email: p.email ?? null, tagline: p.tagline ?? null, bio: p.bio ?? null, photo_url: p.photo_url ?? null, external_id: null,
  }))
  return { halls, sessions, speakers, warnings }
}

const ms = (v) => (v == null ? null : new Date(v).getTime())

/**
 * Halls, upserted by key. With `dryRun` nothing is written and the counts say
 * what would happen. A hall is never withdrawn: sessions point at it by key.
 *
 * @returns {Promise<{ added: number, updated: number, unchanged: number }>}
 */
export async function upsertHalls(eventSlug, halls, { dryRun = false } = {}) {
  const sql = db()
  const have = new Map((await sql`select * from halls where event_slug = ${eventSlug}`).map((r) => [r.key, r]))
  const out = { added: 0, updated: 0, unchanged: 0 }
  for (const h of halls) {
    const row = have.get(h.key)
    const place = h.place ?? null
    const position = h.position ?? 0
    if (row && row.name === h.name && (row.place ?? null) === place && row.position === position) { out.unchanged++; continue }
    if (row) out.updated++
    else out.added++
    if (dryRun) continue
    await sql`
      insert into halls (event_slug, key, name, place, position)
      values (${eventSlug}, ${h.key}, ${h.name}, ${place}, ${position})
      on conflict (event_slug, key) do update
        set name = excluded.name, place = excluded.place, position = excluded.position`
  }
  return out
}

/**
 * Writes the agenda, idempotently. Halls are upserted by key. Sessions are
 * compared field by field, so a second identical run changes nothing. A
 * confirmed session of the same `source` that is missing from the input is
 * withdrawn (never deleted) and named in `removed`; one that comes back is
 * confirmed again. With `dryRun` it only counts.
 *
 * @returns {Promise<{ added: number, updated: number, unchanged: number, removed: string[] }>}
 */
export async function upsertAgenda(eventSlug, { halls = [], sessions = [] }, { source = 'config', dryRun = false } = {}) {
  const sql = db()
  await upsertHalls(eventSlug, halls, { dryRun })
  const existing = new Map((await sql`select * from sessions where event_slug = ${eventSlug}`).map((r) => [r.key, r]))
  const out = { added: 0, updated: 0, unchanged: 0, removed: [] }
  const incoming = new Set()
  for (const s of sessions) {
    incoming.add(s.key)
    const startsAt = new Date(s.starts_at).toISOString()
    const endsAt = new Date(s.ends_at).toISOString()
    const kind = s.kind ?? 'talk'
    const countable = kind === 'break' ? false : s.countable ?? true
    const have = existing.get(s.key)
    if (!have) {
      out.added++
      if (dryRun) continue
      await sql`
        insert into sessions (event_slug, key, hall_key, starts_at, ends_at, title, kind, countable, source, status, external_id)
        values (${eventSlug}, ${s.key}, ${s.hall_key}, ${startsAt}, ${endsAt}, ${s.title}, ${kind}, ${countable},
                ${source}, 'confirmed', ${s.external_id ?? null})`
      continue
    }
    const same = have.hall_key === s.hall_key && ms(have.starts_at) === ms(startsAt) && ms(have.ends_at) === ms(endsAt)
      && have.title === s.title && have.kind === kind && have.countable === countable
      && have.status === 'confirmed' && have.source === source
      && (s.external_id == null || have.external_id === s.external_id)
    if (same) { out.unchanged++; continue }
    out.updated++
    if (dryRun) continue
    await sql`
      update sessions set hall_key = ${s.hall_key}, starts_at = ${startsAt}, ends_at = ${endsAt}, title = ${s.title},
        kind = ${kind}, countable = ${countable}, source = ${source}, status = 'confirmed',
        external_id = ${s.external_id ?? have.external_id ?? null}
      where event_slug = ${eventSlug} and key = ${s.key}`
  }
  // Only rows of the SAME source: a config sync must never withdraw a
  // Sessionize or CSV import, whose sessions the config knows nothing about.
  for (const [key, have] of existing) {
    if (incoming.has(key) || have.status !== 'confirmed' || have.source !== source) continue
    if (!dryRun) await sql`update sessions set status = 'withdrawn' where event_slug = ${eventSlug} and key = ${key}`
    out.removed.push(key)
  }
  out.removed.sort()
  return out
}

/** Confirmed halls (by position) and sessions (by start) of one event. Times are Dates. */
export async function listAgenda(eventSlug) {
  const sql = db()
  const halls = await sql`select key, name, place, position from halls where event_slug = ${eventSlug} order by position, key`
  const rows = await sql`
    select key, hall_key, starts_at, ends_at, title, kind, countable, source, status, external_id
    from sessions where event_slug = ${eventSlug} and status = 'confirmed' order by starts_at, key`
  const sessions = rows.map((r) => ({ ...r, starts_at: new Date(r.starts_at), ends_at: new Date(r.ends_at) }))
  return { halls, sessions }
}

const toMs = (v) => (v == null ? null : new Date(v).getTime())

/** One session with its times as epoch ms (the shape day.js reads). Extra fields a row lacks stay undefined. */
export const sessionMs = (s) => ({ key: s.key, hall_key: s.hall_key, title: s.title, kind: s.kind, countable: s.countable, starts_at: toMs(s.starts_at), ends_at: toMs(s.ends_at) })

/** listAgenda with every session's times in epoch ms. The one place that conversion is made. */
export async function listAgendaMs(eventSlug) {
  const { halls, sessions } = await listAgenda(eventSlug)
  return { halls, sessions: sessions.map(sessionMs) }
}

/**
 * What `setup` does for agendas: upsert every event that has the feature on and
 * an agenda block, and link each session's speakers when the event has speakers
 * on. `events` is listEvents(config). Returns one printable line per event, plus any warnings.
 */
export async function syncAgendas(events) {
  const lines = []
  for (const event of events) {
    if (!event.modules.agenda || !event.agenda || Array.isArray(event.agenda)) continue
    const rows = agendaFromConfig(event)
    const r = await applyAgenda(event.slug, rows, { source: 'config', speakers: !!event.modules.speakers })
    const t = r.sessions
    const parts = [t.added && `${t.added} added`, t.updated && `${t.updated} updated`, t.unchanged && `${t.unchanged} unchanged`,
      t.removed.length && `${t.removed.length} withdrawn: ${t.removed.join(', ')}`].filter(Boolean)
    lines.push(`${event.slug}: ${rows.sessions.length} sessions (${parts.join(', ') || 'no changes'})`)
    lines.push(...rows.warnings.map((w) => `  warning: ${w}`))
  }
  return lines
}
