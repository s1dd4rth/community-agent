// Public: no bearer token. The signed link IS the credential.
import { get, post, json } from '../router.js'
import { checkLink, questions, submit, summary } from '../../feedback.js'
import { principal, requireKind } from '../auth.js'
import { sentOf } from '../../mail/sends.js'
import { db } from '../../db.js'
import { eventFrom } from '../event.js'

const bad = () => json({ ok: false, error: 'bad_link' }, 401)

/**
 * Which event a feedback link is about.
 *
 * Named (?event= or `event` in the body), or else the event of the participant
 * the link was signed for — the emailed link carries only the code, and the
 * platform mints each participant code once across every event. A code that
 * names nobody (a staff address) or several people falls back to the only
 * event asking for feedback, and otherwise asks which.
 */
async function feedbackEvent(url, body, code) {
  const named = url?.searchParams?.get('event') ?? body?.event ?? null
  if (!named) {
    const rows = await db()`select distinct event_slug from participants where upper(code) = upper(${code})`
    if (rows.length === 1 && rows[0].event_slug) return eventFrom(null, { event: rows[0].event_slug }, 'feedback')
  }
  return eventFrom(url, body, 'feedback')
}

get('/api/feedback', async (_req, url) => {
  const c = (url.searchParams.get('c') || '').toUpperCase().trim()
  const s = url.searchParams.get('s') || ''
  if (!c || !checkLink(c, s)) return bad()
  const e = await feedbackEvent(url, null, c)
  if (e.response) return e.response
  const sql = db()
  const [p] = await sql`select code, name from participants
                        where event_slug = ${e.slug} and upper(code) = upper(${c}) limit 1`
  if (!p) return json({ ok: false, error: 'unknown' }, 404)
  const [done] = await sql`select at from feedback where event_slug = ${e.slug} and subject_key = ${c}`
  return json({ ok: true, name: p.name, answered: done?.at || null, questions: await questions() })
})

post('/api/feedback', async (req, url) => {
  const b = await req.json().catch(() => ({}))
  const c = String(b.code || '').toUpperCase().trim()
  if (!c || !checkLink(c, b.sig)) return bad()
  const e = await feedbackEvent(url, b, c)
  if (e.response) return e.response
  return json(await submit(c, { role: b.role, ratings: b.ratings, answers: b.answers, eventSlug: e.slug }))
})

// Admin: what the answers say.
//
// The population is the people who were ASKED, taken from the send ledger —
// not everyone who attended, and not everyone who registered. A response rate
// is only meaningful against the number of invitations that actually went out,
// and the ledger is the one place that knows which of those succeeded.
get('/api/feedback/summary', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'admin')) return json({ ok: false, error: 'unauthorized' }, 401)
  const e = await eventFrom(url, null, 'feedback')
  if (e.response) return e.response
  const asked = await sentOf('feedback')
  return json({ ok: true, ...await summary({ population: asked.length || null, eventSlug: e.slug }) })
})
