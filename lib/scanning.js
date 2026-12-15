// Recording scans: entry, meals, swag.
//
// Every guard here exists because it was missing once. In order of how badly
// each one bit:
//
//   CHECK-IN IS ORDERED FIRST WITHIN A BATCH. The scanner queues offline and
//   uploads everything at once, so a desk out of signal until lunch sends its
//   9 AM check-ins in the same payload as the 1 PM meal scans. Processed in
//   array order, the meal was refused for want of a check-in two items further
//   down the same request.
//
//   RETIRED BADGES ARE REFUSED. Twenty-nine withdrawn codes stayed valid, and
//   two people held two codes each after duplicate merges — the unique index is
//   per code, so the second badge was a clean second lunch.
//
//   THE MESSAGE MATTERS AS MUCH AS THE REFUSAL. A volunteer at a counter cannot
//   adjudicate anything. Every refusal says what to do, and none of them says
//   "turn them away".
//
//   REJECTS ARE KEPT. They are the only evidence that somebody you retired was
//   actually present: their badge is refused rather than recorded, so they
//   leave a reject row and nothing else. That is how one wrongful retirement
//   was caught — at a dinner counter, by the person it happened to.
//
// No DDL on this path, ever. See lib/schema.js.

import { db } from './db.js'
import { verify } from './badges.js'
import { loadConfig } from './config.js'
import { viewFor, requireEventSlug } from './events.js'

export const STATUS = {
  recorded: 'Recorded',
  duplicate: 'Already collected',
  queued: 'Saved — will sync',
  missing_prerequisite: 'Not checked in',
  not_eligible: 'Not on this list',
  invalid_badge: 'Badge not valid',
  unknown_code: 'Code not found',
  not_allowed: 'Not allowed at this station',
  unknown_kind: 'Unknown scan type',
  withdrawn: 'Not on the list',
}

// What a volunteer should DO. Shown under the status, in their own words.
export const GUIDANCE = {
  duplicate: 'They have already had this. If they say otherwise, send them to the help desk.',
  missing_prerequisite: 'They have not checked in yet — send them to the check-in desk.',
  not_eligible: 'This is not on their list. Do not serve from here; send them to an organiser.',
  withdrawn: 'This badge was withdrawn. Do not argue it and do not turn them away — send them to the help desk, who can put them back on in seconds if it is our mistake.',
  invalid_badge: 'Type the code by hand instead. Bright sunlight defeats phone cameras more often than anything else.',
  unknown_code: 'Usually a typo. Search by name instead.',
  not_allowed: 'Wrong desk for this. Point them at the right one.',
}

export async function stationForToken(token) {
  if (!token) return null
  const sql = db()
  // By token alone: a token is unique everywhere, and the station carries the
  // event it was minted for.
  const [s] = await sql`select id, name, allowed_kinds, active, event_slug from stations where token = ${token} limit 1`
  return s?.active ? s : null
}

/** Look somebody up. Also answers whether they are eligible for anything. */
export async function lookup(code, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [p] = await sql`
    select p.code, p.name, p.status, p.attributes,
           t.code as team_code, t.name as team_name, t.status as team_status,
           t.attributes as team_attributes, (t.archived_at is not null) as team_archived
    from participants p left join teams t on t.id = p.team_id
    where p.event_slug = ${eventSlug} and upper(p.code) = upper(${code}) limit 1`
  return p || null
}

/**
 * Eligibility, from config rather than code.
 *
 * The previous system hardcoded `overnightOnly` on two meal kinds. That was
 * fine for one event and useless for a platform, so a kind now names a rule:
 *
 *   eligibility: { source: 'team', path: 'overnight', equals: true }
 *
 * evaluated against the participant's or team's attributes. No rule means
 * everybody is eligible.
 */
export function eligible(kind, person) {
  const rule = kind.eligibility
  if (!rule) return true
  const bag = rule.source === 'participant' ? person.attributes : person.team_attributes
  const value = String(rule.path || '').split('.').reduce((o, k) => (o == null ? undefined : o[k]), bag || {})
  if ('equals' in rule) return value === rule.equals
  if ('in' in rule) return [].concat(rule.in).includes(value)
  return Boolean(value)
}

/**
 * Record a batch.
 *
 * Always returns one result per input, IN INPUT ORDER, because the scanner
 * reconciles its local queue against these by client_scan_id — a short or
 * reordered result array strands queued items on the device.
 */
export async function recordScans(station, items, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  // A desk minted for one event records for that event only. '' is a desk from
  // before events existed: refused until it is re-issued or backfilled, never
  // treated as good for every event.
  if (station?.event_slug === '') {
    throw new Error(`station "${station.name}" was issued before events existed and belongs to no event — issue a new one, or backfill it (docs/MIGRATION.md)`)
  }
  if (station?.event_slug && station.event_slug !== eventSlug) {
    throw new Error(`station "${station.name}" belongs to ${station.event_slug}, not ${eventSlug}`)
  }
  const sql = db()
  const config = viewFor(await loadConfig(), eventSlug, 'scanKinds')
  const kinds = new Map((config.scanKinds || []).map((k) => [k.id, k]))
  const results = new Array(items.length)

  // Check-in first, whatever order the queue uploaded in. See the note above.
  const order = items
    .map((_, i) => i)
    .sort((a, b) => (kinds.get(items[a]?.kind)?.prerequisite ? 1 : 0) - (kinds.get(items[b]?.kind)?.prerequisite ? 1 : 0))

  for (const idx of order) {
    const raw = items[idx] || {}
    const code = String(raw.code || '').toUpperCase().trim()
    const kindId = String(raw.kind || '').trim()
    const clientId = raw.client_scan_id ? String(raw.client_scan_id) : null
    const at = raw.scanned_at ? new Date(raw.scanned_at) : new Date()
    const base = { client_scan_id: clientId, code, kind: kindId }
    const kind = kinds.get(kindId)

    const reject = async (reason, extra = {}) => {
      await sql`insert into scan_rejects (event_slug, participant_code, kind, station, reason, attempted_at)
                values (${eventSlug}, ${code}, ${kindId}, ${station.name}, ${reason}, ${at})`
      results[idx] = { ...base, status: reason, ...extra }
    }

    if (!kind) { results[idx] = { ...base, status: 'unknown_kind' }; continue }
    if (station.allowed_kinds?.length && !station.allowed_kinds.includes(kindId)) {
      results[idx] = { ...base, status: 'not_allowed' }; continue
    }

    // A volunteer typing a code by hand has no signature to present. The
    // signature only ever guarded against forged badges, and a station token is
    // already an authorisation — so manual entries skip it, but are flagged, so
    // "who was let in without a badge" stays answerable.
    const manual = raw.manual === true
    if (!manual && !verify(code, raw.sig)) { await reject('invalid_badge'); continue }

    const person = await lookup(code, { eventSlug })
    if (!person) { await reject('unknown_code'); continue }
    if (person.status !== 'active' || person.team_archived) { await reject('withdrawn', { person }); continue }
    if (!eligible(kind, person)) { await reject('not_eligible', { person }); continue }

    if (kind.prerequisite) {
      const has = await sql`select 1 from scans where event_slug = ${eventSlug}
                            and participant_code = ${code} and kind = ${kind.prerequisite} limit 1`
      if (!has.length) { results[idx] = { ...base, status: 'missing_prerequisite', prerequisite: kind.prerequisite, person }; continue }
    }

    const ins = await sql`
      insert into scans (event_slug, participant_code, kind, station, scanned_at, client_scan_id, manual)
      values (${eventSlug}, ${code}, ${kindId}, ${station.name}, ${at}, ${clientId}, ${manual})
      on conflict do nothing returning id, scanned_at`

    if (ins.length) { results[idx] = { ...base, status: 'recorded', person, manual, scanned_at: ins[0].scanned_at }; continue }

    // Lost the race: either this exact queued scan was already uploaded (a
    // harmless retry) or somebody already collected this item.
    if (clientId) {
      const [mine] = await sql`select scanned_at from scans
                               where event_slug = ${eventSlug} and client_scan_id = ${clientId} limit 1`
      if (mine) { results[idx] = { ...base, status: 'recorded', person, scanned_at: mine.scanned_at, replay: true }; continue }
    }
    const [existing] = await sql`select scanned_at, station from scans
                                 where event_slug = ${eventSlug} and participant_code = ${code} and kind = ${kindId} limit 1`
    await reject('duplicate', { person, existing: existing || null })
  }
  return results
}

/** Gate crossings. Append-only — a person crosses many times over a weekend. */
export async function recordCrossing(code, direction, { recordedBy = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  if (!['in', 'out'].includes(direction)) throw new Error("direction must be 'in' or 'out'")
  await sql`insert into presence_log (event_slug, participant_code, direction, recorded_by)
            values (${eventSlug}, ${String(code).toUpperCase()}, ${direction}, ${recordedBy})`
  return { code, direction }
}
