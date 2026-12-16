// Proposals, review, mentor notes and milestones over HTTP.
//
// All four modules were written, tested and unreachable. Nothing here adds
// logic; it adds a door.
//
// EVERY ROUTE IN THIS FILE IS ADMIN. Submitting a proposal is the one that
// ought to be a team's own action, and it cannot be yet: the platform has three
// credential kinds and none of them is a team. Exposing it on a team code alone
// would let anyone who can guess `DEMO-03` overwrite that team's work, which is
// worse than making the organiser paste it in. The gap is named in
// docs/MIGRATION.md.
import { get, post, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { submit, current, versions, driftSinceReview } from '../../proposals.js'
import { review, latest, queue, failureProfile, STATUSES } from '../../review.js'
import { save, forTeam, needingHelp, coverage } from '../../mentors.js'
import { eventFrom } from '../event.js'

const denied = () => json({ ok: false, error: 'unauthorized' }, 401)
const admin = async (req) => requireKind(await principal(req), 'admin')
const codeOf = (req) => (new URL(req.url).searchParams.get('team') || '').trim()

/**
 * Run a module call, and report a caller's mistake as a caller's mistake.
 *
 * These modules throw deliberately and with a sentence worth reading: "status
 * must be one of validated, iterate, blocked, pending", "no team TEAM-009", "an
 * iterate review must say what to change". Letting those become a generic 500
 * throws the sentence away and tells whoever is integrating that the server is
 * broken, which is both wrong and the harder thing to debug.
 *
 * A 400 with the message is the honest answer. Anything genuinely unexpected
 * still propagates and still becomes a 500.
 */
async function attempt(fn) {
  try {
    return { ok: true, value: await fn() }
  } catch (e) {
    const msg = String(e?.message || e)
    const isCaller = /must be one of|no team |has not submitted|must say what to change|unknown_team/i.test(msg)
    if (!isCaller) throw e
    return { ok: false, response: json({ ok: false, error: 'bad_request', detail: msg }, 400) }
  }
}

// ── proposals ───────────────────────────────────────────────────────────────

get('/api/proposal', async (req) => {
  if (!await admin(req)) return denied()
  const url = new URL(req.url)
  const e = await eventFrom(url, null, 'proposals')
  if (e.response) return e.response
  const team = codeOf(req)
  if (!team) return json({ ok: false, error: 'team_required' }, 400)
  if (url.searchParams.get('history') === '1') {
    return json({ ok: true, versions: await versions(team, { eventSlug: e.slug }) })
  }
  return json({ ok: true, proposal: await current(team, { eventSlug: e.slug }) })
}, { feature: 'proposals' })

post('/api/proposal', async (req) => {
  if (!await admin(req)) return denied()
  const b = await req.json().catch(() => ({}))
  const e = await eventFrom(null, b, 'proposals')
  if (e.response) return e.response
  const team = String(b.team || '').trim()
  if (!team) return json({ ok: false, error: 'team_required' }, 400)
  if (!b.fields || typeof b.fields !== 'object') return json({ ok: false, error: 'fields_required' }, 400)
  const r = await attempt(() => submit(team, b.fields, { submittedBy: b.submittedBy ?? 'api', eventSlug: e.slug }))
  return r.ok ? json({ ok: true, proposal: r.value }) : r.response
}, { feature: 'proposals' })

// ── review ──────────────────────────────────────────────────────────────────

// What is waiting. Ordered oldest first, because a team that submitted on
// Tuesday and is still waiting on Friday is the one the queue exists to
// surface.
get('/api/review/queue', async (req) => {
  if (!await admin(req)) return denied()
  const e = await eventFrom(new URL(req.url), null, 'review')
  if (e.response) return e.response
  return json({ ok: true, queue: await queue({ eventSlug: e.slug }) })
}, { feature: 'review' })

get('/api/review', async (req) => {
  if (!await admin(req)) return denied()
  const e = await eventFrom(new URL(req.url), null, 'review')
  if (e.response) return e.response
  const team = codeOf(req)
  if (!team) return json({ ok: false, error: 'team_required' }, 400)
  return json({
    ok: true,
    review: await latest(team, { eventSlug: e.slug }),
    // A team can revise after being reviewed, which makes the verdict stale
    // without anything saying so. This is the only signal that has happened.
    drift: await driftSinceReview(team, { eventSlug: e.slug }),
  })
}, { feature: 'review' })

post('/api/review', async (req) => {
  if (!await admin(req)) return denied()
  const b = await req.json().catch(() => ({}))
  const e = await eventFrom(null, b, 'review')
  if (e.response) return e.response
  const team = String(b.team || '').trim()
  if (!team) return json({ ok: false, error: 'team_required' }, 400)
  if (!b.status) return json({ ok: false, error: 'status_required', allowed: STATUSES }, 400)
  const r = await attempt(() => review(team, {
    status: b.status,
    checks: b.checks ?? {},
    feedback: b.feedback ?? null,
    reviewer: b.reviewer ?? 'api',
    eventSlug: e.slug,
  }))
  return r.ok ? json({ ok: true, review: r.value }) : r.response
}, { feature: 'review' })

// Where proposals are failing across the whole field. Reading 141 of them one
// at a time hides the pattern; eighteen teams building the same thing is only
// visible from above.
get('/api/review/profile', async (req) => {
  if (!await admin(req)) return denied()
  const e = await eventFrom(new URL(req.url), null, 'review')
  if (e.response) return e.response
  return json({ ok: true, profile: await failureProfile({ eventSlug: e.slug }) })
}, { feature: 'review' })

// ── mentor notes ────────────────────────────────────────────────────────────

get('/api/mentor-notes', async (req) => {
  if (!await admin(req)) return denied()
  const e = await eventFrom(new URL(req.url), null, 'mentorNotes')
  if (e.response) return e.response
  const eventSlug = e.slug
  const team = codeOf(req)
  if (team) return json({ ok: true, notes: await forTeam(team, { eventSlug }) })
  return json({ ok: true, needingHelp: await needingHelp({ eventSlug }), coverage: await coverage({ eventSlug }) })
}, { feature: 'mentorNotes' })

// `save` returns a result that must be read rather than assumed. Its
// predecessor cleared the form whatever happened, and mentors watched notes
// vanish believing they were filed.
post('/api/mentor-notes', async (req) => {
  if (!await admin(req)) return denied()
  const b = await req.json().catch(() => ({}))
  const team = String(b.team || '').trim()
  if (!team) return json({ ok: false, error: 'team_required' }, 400)
  if (!String(b.author || '').trim()) return json({ ok: false, error: 'author_required' }, 400)
  const e = await eventFrom(null, b, 'mentorNotes')
  if (e.response) return e.response
  const result = await save(team, {
    author: b.author,
    note: b.note ?? '',
    needsHelp: b.needsHelp === true,
    points: b.points ?? null,
    eventSlug: e.slug,
  })
  return json({ ok: result.ok !== false, ...result }, result.ok === false ? 400 : 200)
}, { feature: 'mentorNotes' })

// ── milestones: deliberately NOT routed ─────────────────────────────────────
//
// `milestones.board(teams, read, …)` needs a `read` that fetches a team's
// MILESTONES.md from its repository. `lib/repos` can provision a repo, invite
// members and audit access — it cannot read a file out of one. There is no
// reader to pass.
//
// Wiring it anyway would mean handing `async () => null` to board, which is a
// legitimate input meaning "not seeded", so every team would come back
// not_seeded forever and the endpoint would look like a working feature that
// had simply found nothing. That is the exact failure this codebase keeps
// catching: a mechanism reporting a clean result for work it never did.
//
// So it waits for a repo reader. Tracked in docs/MIGRATION.md.
