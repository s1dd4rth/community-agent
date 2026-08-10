// Stable identifiers for people and teams.
//
// Sequential and zero-padded, because they are read aloud at a help desk and
// typed into a scanner by a volunteer at arm's length. A UUID is correct and
// unusable; T4G-0042 can be said across a room.
//
// Never reused, never renumbered. A participant code is printed on a badge and
// every scan keys off it, so it has to survive team changes, merges and
// corrections. Its predecessor learned this by keying scans off a participants
// row id, then discovering the sync deleted and recreated rows during a
// duplicate merge.
import { db } from './db.js'

const pad = (n, w = 4) => String(n).padStart(w, '0')

export async function nextParticipantCode(prefix) {
  const sql = db()
  const [{ max }] = await sql`
    select coalesce(max(nullif(regexp_replace(code, '^.*-', ''), '')::int), 0) max
    from participants where code ~ ${'^' + prefix + '-[0-9]+$'}`
  return `${prefix}-${pad(max + 1)}`
}

export async function nextTeamCode(prefix = 'TEAM') {
  const sql = db()
  const [{ max }] = await sql`
    select coalesce(max(nullif(regexp_replace(code, '^.*-', ''), '')::int), 0) max
    from teams where code ~ ${'^' + prefix + '-[0-9]+$'}`
  return `${prefix}-${pad(max + 1, 3)}`
}
