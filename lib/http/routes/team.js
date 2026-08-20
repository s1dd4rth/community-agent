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
import { db } from '../../db.js'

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
    return { fail: json({ ok: false, error: r.error, detail: r.detail }, r.status) }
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
  const proposal = await current(who.team.code)
  return json({
    ok: true,
    you: { code: who.participant.code, name: who.participant.name },
    team: { code: who.team.code, name: who.team.name, status: who.team.status },
    members,
    proposal: proposal
      ? {
          version: proposal.version,
          fields: proposal.fields,
          submittedAt: proposal.submitted_at,
          submittedBy: proposal.submitted_by,
        }
      : null,
    history: (await versions(who.team.code)).map((v) => ({
      version: v.version, at: v.submitted_at, by: v.submitted_by,
    })),
  })
})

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
  const res = await submit(who.team.code, fields, { submittedBy: who.participant.code })
  return json({ ok: true, ...res })
})
