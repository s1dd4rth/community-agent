// Public: no bearer token. The signed link IS the credential.
import { get, post, json } from '../router.js'
import { checkLink, isPassSubject, questions, submit, summary } from '../../feedback.js'
import { principal, requireKind } from '../auth.js'
import { db } from '../../db.js'
import { loadConfig } from '../../config.js'
import { listEvents, enabledAnywhere } from '../../events.js'
import { eventFrom } from '../event.js'

// The answer for every link that does not open — a pass link, or a participant
// code with a bad or missing signature or naming nobody: the same body and
// status as a page that was never there, so a guesser learns nothing from which
// way it failed.
const notFound = () => json({ ok: false, error: 'not_found' }, 404)

/**
 * Which event a participant-code link is about.
 *
 * Named (?event= or `event` in the body), or else the event of the participant
 * the link was signed for — the emailed link carries only the code, and the
 * platform mints each participant code once across every event. A code
 * held by several people falls back to the only event asking for feedback,
 * and otherwise asks which. A code nobody holds is the shared 404, never a
 * question about events.
 */
async function feedbackEvent(url, body, code) {
  const named = url?.searchParams?.get('event') ?? body?.event ?? null
  if (!named) {
    const rows = await db()`select distinct event_slug from participants where upper(code) = upper(${code})`
    if (rows.length === 1 && rows[0].event_slug) return eventFrom(null, { event: rows[0].event_slug }, 'feedback')
    // Nobody holds this code: not a question about which event, just no such link.
    if (rows.length === 0) return { response: notFound() }
  }
  return eventFrom(url, body, 'feedback')
}

/**
 * Who a pass link is for: the registration, and the event it belongs to.
 *
 * The event comes from the registration row and nowhere else — a URL that
 * names another event changes nothing, because a response filed under the
 * wrong event is a response nobody finds. Only a confirmed registration of an
 * event that is asking may answer.
 *
 * @returns {Promise<{ slug: string, name: string, title: string } | null>} null for every way of not being allowed
 */
async function passHolder(subject, sig) {
  if (!isPassSubject(subject) || !checkLink(subject, sig)) return null
  const id = Number(subject.slice(4))
  if (!Number.isSafeInteger(id)) return null
  const [r] = await db()`select name, event_slug from registrations where id = ${id} and status = 'confirmed'`
  if (!r) return null
  const event = listEvents(await loadConfig()).find((e) => e.slug === r.event_slug)
  if (!event?.modules.feedback) return null
  return { slug: event.slug, name: r.name, title: event.title }
}

/** The participant-code form: only a deployment with teams has participants to look up. */
async function codeHolder(url, body, code, sig) {
  if (!code || !checkLink(code, sig)) return { response: notFound() }
  if (!enabledAnywhere(await loadConfig(), 'teams')) return { response: notFound() }
  const e = await feedbackEvent(url, body, code)
  if (e.response) return e
  const [p] = await db()`select code, name from participants
                         where event_slug = ${e.slug} and upper(code) = upper(${code}) limit 1`
  if (!p) return { response: notFound() }
  return { slug: e.slug, name: p.name }
}

get('/api/feedback', async (_req, url) => {
  const k = (url.searchParams.get('k') || '').trim()
  const s = url.searchParams.get('s') || ''
  let who
  let subject
  if (k) {
    subject = k
    who = await passHolder(k, s)
    if (!who) return notFound()
  } else {
    subject = (url.searchParams.get('c') || '').toUpperCase().trim()
    who = await codeHolder(url, null, subject, s)
    if (who.response) return who.response
  }
  const [done] = await db()`select at from feedback where event_slug = ${who.slug} and subject_key = ${subject}`
  return json({ ok: true, name: who.name, eventTitle: who.title ?? null, answered: done?.at || null, questions: await questions(who.slug) })
}, { feature: 'feedback' })

post('/api/feedback', async (req, url) => {
  const b = await req.json().catch(() => ({}))
  let who
  let subject
  if (b.k) {
    subject = String(b.k).trim()
    who = await passHolder(subject, b.sig)
    if (!who) return notFound()
  } else {
    subject = String(b.code || '').toUpperCase().trim()
    who = await codeHolder(url, b, subject, b.sig)
    if (who.response) return who.response
  }
  return json(await submit(subject, { role: b.role, ratings: b.ratings, answers: b.answers, eventSlug: who.slug }))
}, { feature: 'feedback' })

// Admin: what the answers say.
//
// Two denominators, each from where it is true: the people who were ASKED (the
// send ledger, kind feedback:<event> — invitations that actually went out) and
// the people who were THERE (the door's check-ins, or null when this event has
// no door). A response rate is only meaningful against one of them, and which
// one is the reader's to say.
get('/api/feedback/summary', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'admin')) return json({ ok: false, error: 'unauthorized' }, 401)
  const e = await eventFrom(url, null, 'feedback')
  if (e.response) return e.response
  return json({ ok: true, ...await summary({ eventSlug: e.slug }) })
}, { feature: 'feedback' })
