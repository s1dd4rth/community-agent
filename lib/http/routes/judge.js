import { get, post, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { submitScore } from '../../judging.js'
import { eventFrom } from '../event.js'
import { db } from '../../db.js'

const deny = () => json({ ok: false, error: 'unauthorized' }, 401)

get('/api/judge', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'judge')) return deny()
  const e = await eventFrom(url, null, 'judging')
  if (e.response) return e.response
  const sql = db()
  const cards = await sql`
    select t.code, t.name, s.values, s.updated_at
    from scores s join teams t on t.id = s.team_id
    where s.judge_id = ${who.judge.id} order by s.updated_at desc`
  return json({ ok: true, judge: { name: who.judge.name, panel: who.judge.panel },
                event: e.slug, rubric: e.view.rubric, cards })
})

post('/api/judge', async (req) => {
  const who = await principal(req)
  if (!requireKind(who, 'judge')) return deny()
  const body = await req.json().catch(() => ({}))
  const e = await eventFrom(null, body, 'judging')
  if (e.response) return e.response
  const res = await submitScore(who.judge, {
    teamCode: body.team_code, round: body.round || e.view.rubric.round,
    values: body.values, notes: body.notes, eventSlug: e.slug,
  })
  // A raw error code is useless at an expo table. Say what to do.
  const SAY = {
    team_withdrawn: `${res.team || 'That team'} is no longer in the event. Nothing has been saved — move on to the next table.`,
    unknown_team: 'That team code is not recognised. Check the card, or ask an organiser.',
  }
  return res.ok ? json(res) : json({ ...res, message: SAY[res.error] || res.error }, 400)
})
