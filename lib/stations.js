// Station tokens.
//
// One per physical desk, never one shared and never the admin token. Volunteers
// hold these on their own phones for two days; a shared credential cannot be
// revoked without revoking everybody, and an admin token on twenty phones can
// delete registrations.
//
// Scoped to the kinds a desk may record, so a mis-tap at the lunch counter
// cannot burn somebody's goodie bag. Leave `kinds` empty only for a roaming
// organiser who needs to fix a jam.
import { db } from './db.js'
import { newStationToken } from './badges.js'

export async function mint(name, kinds = []) {
  const sql = db()
  const [s] = await sql`
    insert into stations (token, name, allowed_kinds)
    values (${newStationToken()}, ${name}, ${kinds})
    returning id, token, name, allowed_kinds`
  return s
}

export async function list() {
  const sql = db()
  return sql`
    select s.id, s.token, s.name, s.allowed_kinds, s.active,
           (select count(*)::int from scans where station = s.name) as scans,
           (select max(scanned_at) from scans where station = s.name) as last_scan
    from stations s order by s.id`
}

/** Revoke, never delete: scans.station points at the name and the history matters. */
export async function revokeAll() {
  const sql = db()
  const rows = await sql`update stations set active = false where active returning id, name`
  return rows.length
}

/**
 * Desks that have recorded nothing.
 *
 * Before doors open this is expected. Once check-in is running it means a phone
 * never had its token pasted in — the single most likely morning failure, and
 * otherwise completely invisible.
 */
export async function silent() {
  const sql = db()
  return sql`
    select s.name from stations s
    where s.active and not exists (select 1 from scans where station = s.name)
    order by s.id`
}
