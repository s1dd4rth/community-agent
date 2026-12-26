// Human review of a proposal.
//
// Checks are named and explicit rather than a single yes/no, because the
// interesting fact from the previous event was that twelve of twelve teams sent
// back failed on the SAME check — evidence — and nobody could have known that
// from a pass/fail flag. The distribution is the useful output.
import { db } from './db.js'
import { requireEventSlug } from './events.js'

export const STATUSES = ['validated', 'iterate', 'blocked', 'pending']

export async function review(teamCode, { status, checks = {}, feedback = null, reviewer = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  if (!STATUSES.includes(status)) throw new Error(`status must be one of ${STATUSES.join(', ')}`)
  const [t] = await sql`select id from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  const [p] = await sql`select id, version from proposals where team_id = ${t.id} order by version desc limit 1`
  if (!p) throw new Error(`${teamCode} has not submitted anything to review`)

  // 'iterate' without feedback is the failure mode that matters: a team is told
  // to try again and not told what to change.
  if (status === 'iterate' && !feedback?.trim()) {
    throw new Error('an "iterate" review must say what to change')
  }
  const [r] = await sql`
    insert into reviews (event_slug, team_id, proposal_id, status, checks, feedback, reviewer)
    values (${eventSlug}, ${t.id}, ${p.id}, ${status}, ${JSON.stringify(checks)}, ${feedback}, ${reviewer})
    returning id, status, at`
  if (status === 'validated') {
    await sql`update teams set status = 'validated', updated_at = now() where id = ${t.id}`
  }
  return { id: r.id, status: r.status, proposalVersion: p.version }
}

export async function latest(teamCode, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [r] = await sql`
    select r.status, r.checks, r.feedback, r.reviewer, r.at, p.version
    from reviews r join teams t on t.id = r.team_id join proposals p on p.id = r.proposal_id
    where t.event_slug = ${eventSlug} and t.code = ${teamCode} order by r.at desc limit 1`
  return r || null
}

/** Which check fails most often — the single most useful number for the next event. */
export async function failureProfile({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const rows = await sql`select checks from reviews where event_slug = ${eventSlug} and status = 'iterate'`
  const tally = {}
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.checks || {})) {
      if (v === false) tally[k] = (tally[k] || 0) + 1
    }
  }
  return Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([check, n]) => ({ check, n }))
}

export async function queue({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select t.code, t.name, p.version, p.submitted_at
    from teams t
    join lateral (select id, version, submitted_at from proposals
                  where team_id = t.id order by version desc limit 1) p on true
    where t.event_slug = ${eventSlug} and t.archived_at is null and t.is_fixture = false
      and not exists (select 1 from reviews r where r.proposal_id = p.id)
    order by p.submitted_at`
}
