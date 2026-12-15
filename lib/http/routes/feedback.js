// Public: no bearer token. The signed link IS the credential.
import { get, post, json } from '../router.js'
import { checkLink, questions, submit, summary } from '../../feedback.js'
import { principal, requireKind } from '../auth.js'
import { sentOf } from '../../mail/sends.js'
import { db } from '../../db.js'
import { eventFrom } from '../event.js'
import { enabledNow } from '../../events.js'

const bad = () => json({ ok: false, error: 'bad_link' }, 401)

// Participants are a teams table. Feedback is on for meetups too, where no
// event has teams and the table was never created, so every lookup here asks
// first and finds nobody rather than a missing relation.
const holders = async (query) => (await enabledNow('teams') ? query() : [])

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
    const rows = await holders(() => db()`select distinct event_slug from participants where upper(code) = upper(${code})`)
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
  const [p] = await holders(() => sql`select code, name from participants
                        where event_slug = ${e.slug} and upper(code) = upper(${c}) limit 1`)
  if (!p) return json({ ok: false, error: 'unknown' }, 404)
  const [done] = await sql`select at from feedback where event_slug = ${e.slug} and subject_key = ${c}`
  return json({ ok: true, name: p.name, answered: done?.at || null, questions: await questions() })
}, { feature: 'feedback' })

post('/api/feedback', async (req, url) => {
  const b = await req.json().catch(() => ({}))
  const c = String(b.code || '').toUpperCase().trim()
  if (!c || !checkLink(c, b.sig)) return bad()
  const e = await feedbackEvent(url, b, c)
  if (e.response) return e.response
  return json(await submit(c, { role: b.role, ratings: b.ratings, answers: b.answers, eventSlug: e.slug }))
}, { feature: 'feedback' })

/**
 * How many people this event's feedback was asked of.
 *
 * The send ledger is shared by every event and keyed on the recipient alone,
 * so it cannot be counted whole: with two events asking, each would divide its
 * own answers by both events' invitations and report a rate that is too low.
 * Feedback goes to a participant code, and a code belongs to an event — so an
 * invitation counts for the events whose participants hold that key.
 *
 * A key that is no participant anywhere (a staff address) cannot be placed.
 * It is counted in nobody's denominator and reported as `unattributed`, so the
 * rate is honest about what it leaves out rather than silently wrong.
 */
async function invitedTo(eventSlug) {
  const keys = (await sentOf('feedback')).map((r) => String(r.recipient_key).toUpperCase())
  if (!keys.length) return { population: 0, unattributed: 0 }
  const held = await holders(() => db()`
    select upper(code) as code, event_slug from participants where upper(code) = any(${keys})`)
  const anywhere = new Set(held.map((r) => r.code))
  const here = new Set(held.filter((r) => r.event_slug === eventSlug).map((r) => r.code))
  return {
    population: keys.filter((k) => here.has(k)).length,
    unattributed: keys.filter((k) => !anywhere.has(k)).length,
  }
}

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
  const { population, unattributed } = await invitedTo(e.slug)
  return json({
    ok: true,
    ...await summary({ population: population || null, eventSlug: e.slug }),
    unattributed,
    ...(unattributed ? {
      populationNote: `${unattributed} invitation${unattributed === 1 ? '' : 's'} went to an address that is not `
        + 'a participant of any event, so it is not counted in any event\'s response rate.',
    } : {}),
  })
}, { feature: 'feedback' })
