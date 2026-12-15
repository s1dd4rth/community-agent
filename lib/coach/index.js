// The AI coach: automated feedback on a proposal before a human reads it.
//
// THE SWEEP IS LOAD-BEARING, NOT A CONVENIENCE.
//
// Submitting queues a review; it does not perform one. The cooldown is a
// BATCHING window — teams keep editing, and the accumulated version is reviewed
// once it expires. The predecessor built only that half. A team that revised
// straight after feedback, which is what almost everyone does, saved inside the
// window so no review ran; and when they came back later an unchanged submit
// was deliberately a no-op, so still nothing ran. Their work sat unreviewed and
// nothing told them. Thirty-nine teams were stranded, ten of them for more than
// a day, two days before the deadline.
//
// So: run the sweep on a schedule, and treat a stalled sweep as an outage. From
// a team's side it is indistinguishable from being ignored.
//
// Idempotent by construction: a review stores a snapshot of exactly what it
// read, so once a team is swept its snapshot matches its proposal and it drops
// out of the selection. Re-running costs nothing and cannot double-review.
import { db } from '../db.js'
import { loadConfig } from '../config.js'
import { viewFor, requireEventSlug } from '../events.js'

/** Only these fields make a review worth redoing. Fixing a typo should not. */
export const SUBSTANTIVE = ['problem', 'target_users', 'solution', 'evidence', 'architecture']

const snapshotOf = (fields) =>
  Object.fromEntries(SUBSTANTIVE.map((k) => [k, String(fields?.[k] ?? '').trim()]))

export const changedSubstantially = (before, after) =>
  SUBSTANTIVE.some((k) => (before?.[k] ?? '') !== (after?.[k] ?? ''))

/**
 * Teams whose latest proposal has not been coached, or has changed
 * substantially since it was.
 *
 * `cooldownMinutes` keeps a team out of the queue while they are still typing.
 */
export async function due({ cooldownMinutes = 20, limit = 10, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const rows = await sql`
    select t.id as team_id, t.code, t.name, p.id as proposal_id, p.version, p.fields, p.submitted_at,
           c.snapshot as last_snapshot, c.iteration
    from teams t
    join lateral (select id, version, fields, submitted_at from proposals
                  where team_id = t.id order by version desc limit 1) p on true
    left join lateral (select snapshot, iteration from coach_reviews
                       where team_id = t.id order by at desc limit 1) c on true
    where t.event_slug = ${eventSlug} and t.archived_at is null and t.is_fixture = false
      and p.submitted_at < now() - (${cooldownMinutes} || ' minutes')::interval
    order by p.submitted_at
    limit ${limit * 3}`

  return rows
    .filter((r) => !r.last_snapshot || changedSubstantially(r.last_snapshot, snapshotOf(r.fields)))
    .slice(0, limit)
}

/**
 * Review one team. `ask` is injected — it takes the proposal and returns
 * { verdict, feedback }. Keeping the model out of this module means the
 * platform does not care which one you use, or whether you use one at all.
 */
export async function coachOne(row, ask, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const config = viewFor(await loadConfig(), eventSlug, 'coach')
  const result = await ask({
    team: { code: row.code, name: row.name },
    proposal: row.fields,
    // The coach does not need judging, so an event may have no rubric. The
    // prompt reads null as "no dimensions" rather than failing on it.
    rubric: config.rubric ?? null,
    iteration: (row.iteration || 0) + 1,
  })
  const [saved] = await sql`
    insert into coach_reviews (event_slug, team_id, proposal_id, iteration, verdict, feedback, snapshot)
    values (${eventSlug}, ${row.team_id}, ${row.proposal_id}, ${(row.iteration || 0) + 1},
            ${result.verdict || null}, ${result.feedback || null},
            ${JSON.stringify(snapshotOf(row.fields))})
    returning id, iteration, at`
  return { team: row.code, ...saved, verdict: result.verdict }
}

/**
 * Review a batch.
 *
 * Batched on purpose: each review is a model call of several seconds, so a run
 * of forty would blow a function timeout and leave the work half done with no
 * record of where it stopped. Default ten; call it repeatedly until `remaining`
 * is zero.
 */
export async function sweep(ask, { cooldownMinutes = 20, limit = 10, onError, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const rows = await due({ cooldownMinutes, limit, eventSlug })
  const results = []
  let failed = 0
  for (const r of rows) {
    try { results.push(await coachOne(r, ask, { eventSlug })) }
    catch (e) {
      failed++
      // A team that errors stays due, so the next run picks it up. Reporting
      // it matters — a silent failure here is indistinguishable from being
      // ignored, which is the exact failure this module exists to prevent.
      onError?.(r.code, e)
      results.push({ team: r.code, error: String(e.message || e).slice(0, 160) })
    }
  }
  const remaining = (await due({ cooldownMinutes, limit: 1000, eventSlug })).length
  return { reviewed: results.filter((r) => !r.error).length, failed, remaining, results }
}

/**
 * Is the sweep alive?
 *
 * Ask this rather than trusting a cron. It stalled once for five days after a
 * credential rotation and nobody noticed, because a failing scheduled job is
 * silent by default.
 */
export async function health({ staleMinutes = 90, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [last] = await sql`select max(at) as at from coach_reviews where event_slug = ${eventSlug}`
  const waiting = (await due({ limit: 1000, eventSlug })).length
  const ageMin = last?.at ? (Date.now() - new Date(last.at).getTime()) / 60000 : null
  return {
    lastReviewAt: last?.at || null,
    waiting,
    stalled: waiting > 0 && (ageMin === null || ageMin > staleMinutes),
    ageMinutes: ageMin === null ? null : Math.round(ageMin),
  }
}
