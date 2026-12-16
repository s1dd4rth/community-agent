// The live picture: who is here, what they have collected, what is outstanding.
//
// THE POINT OF THIS MODULE IS THE DENOMINATOR.
//
// Its predecessor divided every scan kind by "all registered participants" —
// 899 people, including 443 whose teams never made the final field and everyone
// who had withdrawn. So check-in at 100% displayed as 51%, and a dinner service
// that had fed everybody entitled to it displayed as 41%.
//
// Numbers wrong in the reassuring direction are worse than no numbers. Nobody
// opens another desk when the board says half the room is still outside, and
// nobody stands down when it says so either.
//
// So each kind carries its own eligible population, derived from the same
// eligibility rules the scanner enforces, and split into who could collect it
// right now versus who is still behind the gate that unlocks it.
import { db } from './db.js'
import { loadConfig } from './config.js'
import { viewFor, requireEventSlug } from './events.js'
import { eligible } from './scanning.js'

export async function snapshot({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const config = viewFor(await loadConfig(), eventSlug, 'scanKinds')
  const kinds = config.scanKinds || []

  const people = await sql`
    select p.code, p.name, p.attributes,
           t.code as team_code, t.name as team_name,
           t.attributes as team_attributes
    from participants p
    join teams t on t.id = p.team_id
    where p.event_slug = ${eventSlug} and p.status = 'active'
      and t.archived_at is null and t.is_fixture = false and t.status = 'validated'`

  const rows = await sql`select participant_code, kind from scans where event_slug = ${eventSlug}`
  const done = new Map()
  for (const r of rows) {
    if (!done.has(r.kind)) done.set(r.kind, new Set())
    done.get(r.kind).add(String(r.participant_code).toUpperCase())
  }
  const has = (kind, code) => done.get(kind)?.has(String(code).toUpperCase()) || false

  const summary = kinds.map((k) => {
    const pool = people.filter((p) => eligible(k, p))
    const reachable = k.prerequisite ? pool.filter((p) => has(k.prerequisite, p.code)) : pool
    const collected = pool.filter((p) => has(k.id, p.code))
    return {
      id: k.id,
      label: k.label,
      eligible: pool.length,
      collected: collected.length,
      // Could collect right now: eligible AND through the gate.
      waiting: reachable.length - collected.length,
      // Eligible but not yet through the gate. A different problem with a
      // different fix, and conflating the two sends people to the wrong queue.
      gated: pool.length - reachable.length,
      pct: pool.length ? Math.round((collected.length / pool.length) * 100) : 0,
    }
  })

  // Anything collected by somebody with no check-in on record. Should be zero,
  // because the scanner refuses it — a non-zero number means an offline desk
  // has not finished syncing, which is information rather than alarm.
  const gate = kinds.find((k) => !k.prerequisite)?.id
  const orphans = []
  if (gate) {
    for (const [kind, codes] of done) {
      if (kind === gate) continue
      for (const c of codes) if (!has(gate, c)) orphans.push({ code: c, kind })
    }
  }

  const arrived = gate ? people.filter((p) => has(gate, p.code)).length : null
  return { at: new Date().toISOString(), attending: people.length, arrived, summary, orphans }
}

/**
 * Everyone we retired who has since tried to scan.
 *
 * This is the ONLY evidence that a closure was wrong. A retired badge is
 * refused rather than recorded, so somebody who walks in after being closed
 * leaves a scan_rejects row and nothing else. Run it after every meal service.
 */
export async function wronglyClosed({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select r.participant_code, r.kind, r.reason, r.attempted_at, r.station,
           p.name, p.status, t.code as team_code
    from scan_rejects r
    left join participants p on p.event_slug = r.event_slug and upper(p.code) = upper(r.participant_code)
    left join teams t on t.id = p.team_id
    where r.event_slug = ${eventSlug} and r.reason in ('withdrawn', 'not_eligible')
    order by r.attempted_at desc`
}

/** Who is in the building, by the gate log rather than by check-in. */
export async function presence({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const rows = await sql`
    select distinct on (participant_code) participant_code, direction, at
    from presence_log where event_slug = ${eventSlug} order by participant_code, at desc`
  return {
    inside: rows.filter((r) => r.direction === 'in').length,
    outside: rows.filter((r) => r.direction === 'out').length,
    rows,
  }
}
