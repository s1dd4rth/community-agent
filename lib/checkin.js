// Checking people in at the door of a community event.
//
// BUILT BESIDE THE HACKATHON SCANNER, NOT ON TOP OF IT. That scanner keys on a
// participant code — one per person, for one weekend — and allows one check-in
// per code, ever. A community runs thirty evenings and the same face comes to
// ten of them, so here the unit is the REGISTRATION: one per person per event,
// and a check-in belongs to exactly one. What the two share is the screen's
// habits, which are the part that was proven: a queue that survives the venue
// wifi, a second scan that says when rather than refusing, and nothing that
// tells a volunteer to turn somebody away.
//
// Two ways in, and both are first-class. The pass link in the confirmation
// email opens a page with a QR on it. And a volunteer can type two letters of a
// name — because a phone with a cracked screen, a flat battery, or an email
// that went to spam must never be the reason somebody waits at a door.
import { createHmac, timingSafeEqual, randomInt } from 'node:crypto'
import { db } from './db.js'

// ── the pass ─────────────────────────────────────────────────────────────────
//
// Signed with BADGE_SECRET, the platform's signing key, under a prefix so a
// pass signature can never be replayed as a badge signature or the other way
// round. Sixteen hex characters rather than the badge's eight: registration ids
// are sequential, so the signature is the only thing between a guessed id and
// somebody else's pass.

const key = () => process.env.BADGE_SECRET || ''

export function passSig(id) {
  const k = key()
  if (k.length < 16) throw new Error('BADGE_SECRET must be set (16+ characters) before a pass can be signed')
  return createHmac('sha256', k).update(`checkin:${String(id)}`).digest('hex').slice(0, 16)
}

export function passValid(id, sig) {
  if (!id || !sig || key().length < 16) return false
  const want = Buffer.from(passSig(id))
  const got = Buffer.from(String(sig).toLowerCase())
  return want.length === got.length && timingSafeEqual(want, got)
}

/** The link in the email, and what the QR on the pass page encodes. */
export function passUrl(siteUrl, id) {
  if (!siteUrl || !id || key().length < 16) return null
  return `${String(siteUrl).replace(/\/$/, '')}/pass?r=${encodeURIComponent(id)}&s=${passSig(id)}`
}

/** Pull a registration id and signature out of whatever a QR held. */
export function readPass(raw) {
  try {
    const u = new URL(String(raw).trim())
    const r = u.searchParams.get('r')
    const s = u.searchParams.get('s')
    return r && s ? { r, s } : null
  } catch {
    return null
  }
}

// ── desks ────────────────────────────────────────────────────────────────────
//
// A desk code is typed by a volunteer on a phone, once, so it is short and has
// no characters that read alike (no 0/O, 1/I/L). Twelve characters from 31 is
// about 59 bits: far past guessing, still typeable at a door.

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function newDeskCode() {
  let s = ''
  for (let i = 0; i < 12; i++) s += ALPHABET[randomInt(ALPHABET.length)]
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`
}

/** What a volunteer typed, in the form it was stored: case and dashes forgiven. */
export function normaliseDeskCode(input) {
  const s = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return s.length === 12 ? `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}` : null
}

export async function createDesk({ eventSlug, name }) {
  if (!eventSlug) throw new Error('a desk needs an event')
  const sql = db()
  const rows = await sql`
    insert into checkin_desks (code, event_slug, name)
    values (${newDeskCode()}, ${eventSlug}, ${String(name || 'Door').slice(0, 60)})
    returning id, code, event_slug, name, active, created_at`
  return rows[0]
}

export async function listDesks(eventSlug = null) {
  const sql = db()
  return eventSlug
    ? sql`select id, code, event_slug, name, active, created_at from checkin_desks
          where event_slug = ${eventSlug} order by created_at desc`
    : sql`select id, code, event_slug, name, active, created_at from checkin_desks
          order by created_at desc`
}

export async function setDeskActive(id, active) {
  const sql = db()
  const rows = await sql`
    update checkin_desks set active = ${Boolean(active)} where id = ${id}
    returning id, active`
  return rows[0] || null
}

/** The desk a typed code belongs to, if it is switched on. */
export async function deskByCode(code) {
  const c = normaliseDeskCode(code)
  if (!c) return null
  const sql = db()
  const rows = await sql`
    select id, code, event_slug, name from checkin_desks
    where code = ${c} and active limit 1`
  return rows[0] || null
}

// ── who is expected ──────────────────────────────────────────────────────────

/**
 * Everybody registered for one event, for searching by name at the door.
 *
 * Names and the employer someone gave, nothing else. The organisation is there
 * because two people with the same first name is an ordinary evening, and the volunteer
 * needs something to tell them apart that is not an email address.
 */
export async function roster(eventSlug) {
  const sql = db()
  const rows = await sql`
    select r.id, r.name, r.payload->>'organisation' as organisation, c.checked_in_at
    from registrations r
    left join checkins c on c.registration_id = r.id
    where r.event_slug = ${eventSlug}
    order by lower(r.name), r.id`
  return rows.map((r) => ({
    r: String(r.id), n: r.name, o: r.organisation || null, at: r.checked_in_at || null,
  }))
}

// ── checking in ──────────────────────────────────────────────────────────────

// A desk that was offline uploads later with the time it actually scanned.
// Trusted within reason: not in the future, not from before the event's week.
function when(scannedAt, now = Date.now()) {
  const t = Date.parse(scannedAt || '')
  if (!Number.isFinite(t) || t > now + 60_000 || t < now - 7 * 86_400_000) return new Date(now).toISOString()
  return new Date(t).toISOString()
}

/**
 * Record a batch of check-ins from one desk.
 *
 * Every item gets exactly one result, in order, carrying its client_scan_id —
 * the queue on the device drops only what has a verdict, so an item without
 * one would sit there forever or, worse, vanish.
 *
 * Statuses, and none of them means "refuse":
 *   checked_in   recorded now (or this exact attempt was recorded before)
 *   already      checked in earlier — `at` and `desk` say when and where
 *   wrong_event  registered, but for a different evening — `event` says which
 *   invalid_pass the QR's signature does not match (a typed name never gets this)
 *   unknown      no such registration
 */
export async function checkIn({ desk, items }) {
  const sql = db()
  const out = []
  for (const it of items) {
    const base = { client_scan_id: it.client_scan_id || null }
    const id = /^\d{1,18}$/.test(String(it.r || '')) ? String(it.r) : null
    if (!id) { out.push({ ...base, status: 'unknown' }); continue }
    // A typed name is the desk vouching for the person, the same way manual
    // entry works on the badge scanner. A scanned QR has to prove itself.
    if (!it.manual && !passValid(id, it.s)) { out.push({ ...base, status: 'invalid_pass' }); continue }

    const [reg] = await sql`select id, name, event_slug from registrations where id = ${id}`
    if (!reg) { out.push({ ...base, status: 'unknown' }); continue }
    const person = { r: String(reg.id), name: reg.name }
    if (reg.event_slug !== desk.event_slug) {
      out.push({ ...base, status: 'wrong_event', person, event: reg.event_slug })
      continue
    }

    const inserted = await sql`
      insert into checkins (registration_id, event_slug, desk, manual, client_scan_id, checked_in_at)
      values (${reg.id}, ${reg.event_slug}, ${desk.name}, ${Boolean(it.manual)}, ${it.client_scan_id || null}, ${when(it.scanned_at)})
      on conflict do nothing
      returning checked_in_at`
    if (inserted.length) {
      out.push({ ...base, status: 'checked_in', person, at: inserted[0].checked_in_at })
      continue
    }
    const [prior] = await sql`
      select desk, client_scan_id, checked_in_at from checkins where registration_id = ${reg.id}`
    // The same attempt uploaded twice is the same check-in, not a second one.
    const replay = prior && it.client_scan_id && prior.client_scan_id === it.client_scan_id
    out.push(replay
      ? { ...base, status: 'checked_in', person, at: prior.checked_in_at, replay: true }
      : { ...base, status: 'already', person, at: prior?.checked_in_at || null, desk: prior?.desk || null })
  }
  return out
}

/** One registration and its check-in, for the pass page. Null if there is none. */
export async function passFor(id) {
  if (!/^\d{1,18}$/.test(String(id || ''))) return null
  const sql = db()
  const rows = await sql`
    select r.id, r.name, r.event_slug, c.checked_in_at
    from registrations r left join checkins c on c.registration_id = r.id
    where r.id = ${id}`
  return rows[0] || null
}

/** Checked-in count per event, counted from the rows. */
export async function checkinCounts() {
  const sql = db()
  const rows = await sql`select event_slug, count(*)::int as n from checkins group by event_slug`
  return Object.fromEntries(rows.map((r) => [r.event_slug, r.n]))
}
