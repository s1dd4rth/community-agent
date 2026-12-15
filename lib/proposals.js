// Proposals, versioned.
//
// The previous system kept one row per team and overwrote it on every edit. So
// when a team's problem statement was replaced after validation — legitimately,
// their data source had disappeared — there was no way to answer "what did the
// reviewer actually approve?". The old text was simply gone.
//
// Here a submission is always a new version. Nothing is ever overwritten, a
// review points at the exact version it read, and the diff between what was
// validated and what was demoed is recoverable.
import { db } from './db.js'
import { requireEventSlug } from './events.js'

/** Submit. Always creates a version; identical resubmissions are a no-op. */
export async function submit(teamCode, fields, { submittedBy = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [t] = await sql`select id, code, status from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)

  const [latest] = await sql`
    select id, version, fields from proposals
    where team_id = ${t.id} order by version desc limit 1`

  // An unchanged resubmission is somebody pressing save twice, not a new
  // version. Treating it as one would reset a cooldown and re-trigger review.
  if (latest && JSON.stringify(latest.fields) === JSON.stringify(fields)) {
    return { unchanged: true, version: latest.version, id: latest.id }
  }
  const version = (latest?.version || 0) + 1
  const [p] = await sql`
    insert into proposals (event_slug, team_id, version, fields, submitted_by)
    values (${eventSlug}, ${t.id}, ${version}, ${JSON.stringify(fields)}, ${submittedBy})
    returning id, version, submitted_at`
  if (t.status === 'forming') {
    await sql`update teams set status = 'submitted', updated_at = now() where id = ${t.id}`
  }
  return { id: p.id, version: p.version, changed: changedFields(latest?.fields, fields) }
}

const changedFields = (before = {}, after = {}) =>
  [...new Set([...Object.keys(before || {}), ...Object.keys(after)])]
    .filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after[k]))

export async function current(teamCode, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [p] = await sql`
    select p.id, p.version, p.fields, p.submitted_at, p.submitted_by
    from proposals p join teams t on t.id = p.team_id
    where t.event_slug = ${eventSlug} and t.code = ${teamCode} order by p.version desc limit 1`
  return p || null
}

export async function versions(teamCode, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select p.id, p.version, p.submitted_at, p.submitted_by
    from proposals p join teams t on t.id = p.team_id
    where t.event_slug = ${eventSlug} and t.code = ${teamCode} order by p.version`
}

/** What changed between the version a review read and the one that exists now. */
export async function driftSinceReview(teamCode, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [r] = await sql`
    select r.proposal_id, r.status, r.at from reviews r join teams t on t.id = r.team_id
    where t.event_slug = ${eventSlug} and t.code = ${teamCode} order by r.at desc limit 1`
  if (!r) return null
  const [reviewed] = await sql`select version, fields from proposals where id = ${r.proposal_id}`
  const now = await current(teamCode, { eventSlug })
  if (!reviewed || !now || reviewed.version === now.version) return { drifted: false }
  return {
    drifted: true,
    reviewedVersion: reviewed.version,
    currentVersion: now.version,
    fields: changedFields(reviewed.fields, now.fields),
  }
}
