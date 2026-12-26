// What a team can see and change about itself.
//
// Public in the same sense the feedback form is public: no bearer token, the
// signed link is the credential. Everything here is scoped to the caller's own
// team by the SERVER — the team code is never taken from the request. That is
// the whole security model in one sentence, and it is why there is no `team`
// parameter anywhere below.
import { get, post, json } from '../router.js'
import { teamPrincipal } from '../team-auth.js'
import { current, versions } from '../../proposals.js'
import { create, joinByCode, addMember } from '../../teams.js'
import { loadConfig } from '../../config.js'
import { db } from '../../db.js'

/** How many people a team may hold. Config, with the size T4G actually ran. */
const maxSize = async () => {
  try { return (await loadConfig())?.teams?.maxSize || 4 } catch { return 4 }
}

// A wrong link and a link belonging to somebody who has been withdrawn are
// different problems with different remedies, and the page can only say the
// right thing if the API distinguishes them.
const REASONS = {
  inactive: { status: 403, error: 'inactive', detail: 'This place has been given up or withdrawn.' },
  no_team: { status: 409, error: 'no_team', detail: 'You are not on a team yet.' },
  archived: { status: 409, error: 'archived', detail: 'This team is no longer in the event.' },
}

const resolve = async (url) => {
  const who = await teamPrincipal(url)
  if (!who) return { fail: json({ ok: false, error: 'bad_link' }, 401) }
  if (who.reason) {
    const r = REASONS[who.reason]
    return {
      fail: json({
        ok: false,
        error: r.error,
        detail: r.detail,
        // Returned so the page can address them by name while they form a
        // team. They have already proved who they are to get this far, so
        // this discloses nothing they did not arrive with.
        you: who.participant
          ? { code: who.participant.code, name: who.participant.name }
          : undefined,
      }, r.status),
    }
  }
  return { who }
}

/**
 * The same check for the two routes that exist BECAUSE somebody has no team.
 * `no_team` is the state they are in, not a failure, so only a bad link or a
 * withdrawn place refuses here.
 */
const resolveTeamless = async (url) => {
  const who = await teamPrincipal(url)
  if (!who) return { fail: json({ ok: false, error: 'bad_link' }, 401) }
  if (who.reason === 'inactive') {
    return { fail: json({ ok: false, error: 'inactive', detail: REASONS.inactive.detail }, 403) }
  }
  if (who.team) {
    return { fail: json({
      ok: false, error: 'already_on_a_team',
      detail: `You are already on ${who.team.name}.`,
    }, 409) }
  }
  return { who }
}

get('/api/team', async (_req, url) => {
  const { who, fail } = await resolve(url)
  if (fail) return fail

  const sql = db()
  const members = await sql`
    select code, name from participants
    where team_id = ${who.team.id} and status = 'active' order by name`

  // The review verdict is deliberately absent. A team seeing "blocked" with no
  // human attached to it is how you get somebody quitting at 2am; the mentor
  // note is the channel that carries a verdict, and it carries a person with it.
  // The event is the participant's own, never the request's.
  const eventSlug = who.participant.event_slug
  const proposal = await current(who.team.code, { eventSlug })
  return json({
    ok: true,
    you: { code: who.participant.code, name: who.participant.name },
    team: { code: who.team.code, name: who.team.name, status: who.team.status },
    // Only ever returned here, which is to say only to somebody who has already
    // proved they are on this team. It is the credential for joining, so it
    // does not belong on any listing an organiser or a judge can read casually.
    joinCode: who.team.join_code || null,
    // The size comes from config, so the page must be told it rather than
    // assume it — a screen saying "1 place left" against a different limit is
    // worse than a screen saying nothing.
    maxSize: await maxSize(),
    full: members.length >= await maxSize(),
    members,
    proposal: proposal
      ? {
          version: proposal.version,
          fields: proposal.fields,
          submittedAt: proposal.submitted_at,
          submittedBy: proposal.submitted_by,
        }
      : null,
    history: (await versions(who.team.code, { eventSlug })).map((v) => ({
      version: v.version, at: v.submitted_at, by: v.submitted_by,
    })),
  })
}, { feature: 'teams' })

post('/api/team/create', async (req, url) => {
  const { who, fail } = await resolveTeamless(url)
  if (fail) return fail

  const body = await req.json().catch(() => ({}))
  const name = String(body.name || '').trim()
  if (!name) return json({ ok: false, error: 'name_required', detail: 'Your team needs a name.' }, 400)
  if (name.length > 80) {
    return json({ ok: false, error: 'name_too_long', detail: 'Keep it under 80 characters.' }, 400)
  }

  const eventSlug = who.participant.event_slug
  const team = await create({ name, track: body.track || null, actor: who.participant.code, eventSlug })
  // The creator joins their own team. Doing this here rather than inside
  // create() keeps create() usable by an organiser setting up a fixture team
  // that nobody is on yet.
  await addMember(team.code, who.participant.code, { reason: 'created the team', actor: who.participant.code, eventSlug })
  return json({ ok: true, team: { code: team.code, name: team.name }, joinCode: team.join_code })
}, { feature: 'teams' })

// Each refusal names its own reason. The person reading it is standing next to
// the teammate who just read them the code, and "could not join" gives the two
// of them nothing to do about it.
const JOIN_ERRORS = {
  no_code: [400, 'Enter the code your teammate gave you.'],
  unknown_code: [404, 'No team has that code. Check it with whoever gave it to you — it is six characters, and O, I and L never appear in one.'],
  team_archived: [409, 'That team is no longer in the event.'],
  team_full: [409, 'That team is already full.'],
  already_on_a_team: [409, 'You are already on a team. Ask an organiser to move you.'],
  inactive: [403, 'This place has been given up or withdrawn.'],
  no_participant: [401, 'We cannot find you.'],
}

post('/api/team/join', async (req, url) => {
  const { who, fail } = await resolveTeamless(url)
  if (fail) return fail

  const body = await req.json().catch(() => ({}))
  try {
    const res = await joinByCode(body.joinCode, who.participant.code, {
      maxSize: await maxSize(),
      actor: who.participant.code,
      eventSlug: who.participant.event_slug,
    })
    return json({ ok: true, ...res })
  } catch (e) {
    const known = JOIN_ERRORS[e.message]
    if (!known) throw e
    return json({ ok: false, error: e.message, detail: known[1] }, known[0])
  }
}, { feature: 'teams' })

// The fields a team may write.
//
// TAKEN FROM THE COACH RATHER THAN CHOSEN HERE. The first draft of this list
// invented its own names — `users`, `stack`, `links` — which read perfectly
// well and are read by nothing. SUBSTANTIVE is what the review pipeline keys
// off: a proposal whose target_users is empty because the form called it
// `users` is a proposal the coach sees as unanswered, and every team would have
// filled the form in good faith and been marked incomplete.
//
// `links` is ours and is deliberately outside SUBSTANTIVE — editing a
// repository URL should not put a team back in the review queue.
import { SUBSTANTIVE } from '../../coach/index.js'

const FIELDS = [...SUBSTANTIVE, 'links']
const LIMIT = 4000

post('/api/team/proposal', async (req, url) => {
  const { who, fail } = await resolve(url)
  if (fail) return fail

  const body = await req.json().catch(() => ({}))
  const fields = {}
  for (const k of FIELDS) {
    const v = body.fields?.[k]
    if (v === undefined || v === null) continue
    const s = String(v).trim()
    // Length is capped rather than rejected. Somebody who has written 4,200
    // characters at 1am should not be told to go away and count; and a limit
    // that rejects the whole submission loses the other four answers with it.
    if (s) fields[k] = s.slice(0, LIMIT)
  }

  if (!Object.keys(fields).length) {
    return json({ ok: false, error: 'empty', detail: 'Nothing to save yet.' }, 400)
  }

  // submitted_by is the PERSON, which is the reason the link is per participant
  // rather than per team. Without it this column would record the team that
  // already owns the row.
  const { submit } = await import('../../proposals.js')
  const res = await submit(who.team.code, fields, {
    submittedBy: who.participant.code,
    eventSlug: who.participant.event_slug,
  })
  return json({ ok: true, ...res })
}, { feature: 'proposals' })
