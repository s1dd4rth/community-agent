// Speakers, and which sessions they are in.
//
// A speaker is addressed by (event_slug, key), never by name, so a corrected
// spelling keeps the same person. The same person on two sessions is one row
// here and two links in `session_speakers`.
//
// NEVER DELETES, like the agenda: a speaker who disappears from a re-import of
// the same source is set to `withdrawn` and named, and a person decides what
// that means. `listSpeakers` shows confirmed speakers only.
import { db } from './db.js'

const FIELDS = ['name', 'email', 'tagline', 'bio', 'photo_url', 'external_id']
const orNull = (v) => (v == null || v === '' ? null : v)

/**
 * Writes speakers, idempotently. Rows are `{ key, name, email?, tagline?, bio?,
 * photo_url?, external_id? }`. A confirmed speaker of the same `source` that is
 * missing from the input is withdrawn and named in `removed`. With `dryRun` it
 * only counts.
 *
 * @returns {Promise<{ added: number, updated: number, unchanged: number, removed: string[] }>}
 */
export async function upsertSpeakers(eventSlug, rows, { source = 'config', dryRun = false } = {}) {
  const sql = db()
  const existing = new Map((await sql`select * from speakers where event_slug = ${eventSlug}`).map((r) => [r.key, r]))
  const out = { added: 0, updated: 0, unchanged: 0, removed: [] }
  const incoming = new Set()
  for (const s of rows) {
    incoming.add(s.key)
    const v = Object.fromEntries(FIELDS.map((f) => [f, orNull(s[f])]))
    const have = existing.get(s.key)
    if (!have) {
      out.added++
      if (dryRun) continue
      await sql`
        insert into speakers (event_slug, key, name, email, tagline, bio, photo_url, source, status, external_id)
        values (${eventSlug}, ${s.key}, ${v.name}, ${v.email}, ${v.tagline}, ${v.bio}, ${v.photo_url}, ${source}, 'confirmed', ${v.external_id})`
      continue
    }
    const same = FIELDS.every((f) => (have[f] ?? null) === v[f]) && have.status === 'confirmed' && have.source === source
    if (same) { out.unchanged++; continue }
    out.updated++
    if (dryRun) continue
    await sql`
      update speakers set name = ${v.name}, email = ${v.email}, tagline = ${v.tagline}, bio = ${v.bio},
        photo_url = ${v.photo_url}, external_id = ${v.external_id}, source = ${source}, status = 'confirmed'
      where event_slug = ${eventSlug} and key = ${s.key}`
  }
  for (const [key, have] of existing) {
    if (incoming.has(key) || have.status !== 'confirmed' || have.source !== source) continue
    if (!dryRun) await sql`update speakers set status = 'withdrawn' where event_slug = ${eventSlug} and key = ${key}`
    out.removed.push(key)
  }
  out.removed.sort()
  return out
}

/** Confirmed speakers of one event, by name, each with the keys of their confirmed sessions. */
export async function listSpeakers(eventSlug) {
  const sql = db()
  const rows = await sql`
    select key, name, email, tagline, bio, photo_url, source, status, external_id
    from speakers where event_slug = ${eventSlug} and status = 'confirmed' order by name, key`
  const links = await sql`
    select l.session_key, l.speaker_key from session_speakers l
    join sessions s on s.event_slug = l.event_slug and s.key = l.session_key and s.status = 'confirmed'
    where l.event_slug = ${eventSlug} order by l.session_key`
  return rows.map((r) => ({ ...r, sessions: links.filter((l) => l.speaker_key === r.key).map((l) => l.session_key) }))
}

/** Makes `speakerKeys` exactly the speakers of one session: links not named are removed, new ones added. */
export async function linkSpeakers(eventSlug, sessionKey, speakerKeys) {
  const sql = db()
  const keys = [...new Set(speakerKeys)]
  const have = (await sql`select speaker_key from session_speakers where event_slug = ${eventSlug} and session_key = ${sessionKey}`)
    .map((r) => r.speaker_key)
  for (const k of have) {
    if (!keys.includes(k)) await sql`delete from session_speakers where event_slug = ${eventSlug} and session_key = ${sessionKey} and speaker_key = ${k}`
  }
  for (const k of keys) {
    if (have.includes(k)) continue
    await sql`insert into session_speakers (event_slug, session_key, speaker_key) values (${eventSlug}, ${sessionKey}, ${k})`
  }
}
