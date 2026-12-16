// The door: checking people in at a community event.
//
// Two audiences, kept apart. A volunteer holds a DESK CODE, which opens one
// event's roster and the check-in endpoint and nothing else — names to search
// by, never addresses or phone numbers, and not the dashboard. An organiser
// holds the admin token and makes, lists and switches off desk codes with the
// /api/checkin/desks endpoints below (README shows the calls). See lib/checkin.js for why this is not the hackathon scanner.
import { get, post, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { deskByCode, roster, checkIn, createDesk, listDesks, setDeskActive } from '../../checkin.js'
import { loadSiteConfig } from '../../config.js'
import { readSite } from '../../site.js'

const denied = () => json({ ok: false, error: 'unauthorized' }, 401)

// The desk code arrives the way every other credential here does, as a bearer
// token, so the door screen and the scanner share one way of signing in.
async function desk(req) {
  const h = req.headers.get('authorization') || ''
  const m = h.match(/^Bearer\s+(.+)$/i)
  return m ? deskByCode(m[1]).catch(() => null) : null
}

const events = async () => readSite(await loadSiteConfig()).events
const titleOf = (list, slug) => list.find((e) => e.slug === slug)?.title || slug

// The route-level gate asks whether ANY event has check-in. Each of these also
// asks whether THIS event does: a desk code for an event that has since
// switched check-in off, or an organiser naming such an event, gets the same
// 404 as a route that does not exist.
const notFound = () => json({ ok: false, error: 'not_found' }, 404)
const checkinOn = async (slug) => Boolean((await events()).find((e) => e.slug === slug)?.checkin)

// What the door screen shows once a code is accepted: which evening this is.
// A volunteer who typed the code for last month's event should find out here,
// at the table, rather than from the first person who is "not on the list".
get('/api/checkin/desk', async (req) => {
  const d = await desk(req)
  if (!d) return denied()
  if (!await checkinOn(d.event_slug)) return notFound()
  const e = (await events()).find((x) => x.slug === d.event_slug)
  return json({
    ok: true,
    desk: d.name,
    event: { slug: d.event_slug, title: e?.title || d.event_slug, start: e?.start || null, venue: e?.venue || null },
  })
}, { feature: 'checkin' })

get('/api/checkin/roster', async (req) => {
  const d = await desk(req)
  if (!d) return denied()
  if (!await checkinOn(d.event_slug)) return notFound()
  return json({ ok: true, roster: await roster(d.event_slug) })
}, { feature: 'checkin' })

post('/api/checkin', async (req) => {
  const d = await desk(req)
  if (!d) return denied()
  if (!await checkinOn(d.event_slug)) return notFound()
  const body = await req.json().catch(() => null)
  const items = Array.isArray(body?.items) ? body.items.slice(0, 200) : null
  if (!items) return json({ ok: false, error: 'items_required' }, 400)
  const results = await checkIn({ desk: d, items })
  // A pass for another evening names that evening, so the volunteer can say
  // "this is for the 31st" instead of "you are not on the list".
  const list = await events()
  for (const r of results) if (r.status === 'wrong_event') r.eventTitle = titleOf(list, r.event)
  return json({ ok: true, results })
}, { feature: 'checkin' })

// ── for organisers ───────────────────────────────────────────────────────────

get('/api/checkin/desks', async (req, url) => {
  if (!requireKind(await principal(req), 'admin')) return denied()
  const named = url.searchParams.get('event') || null
  if (named && (await events()).some((e) => e.slug === named) && !await checkinOn(named)) return notFound()
  return json({ ok: true, desks: await listDesks(named) })
}, { feature: 'checkin' })

post('/api/checkin/desks', async (req) => {
  if (!requireKind(await principal(req), 'admin')) return denied()
  const b = await req.json().catch(() => ({}))
  const slug = String(b.event || '').trim()
  // A desk for an event that does not exist would check nobody in, and the
  // volunteer would find that out with a queue in front of them.
  if (!(await events()).some((e) => e.slug === slug)) return json({ ok: false, error: 'unknown_event' }, 400)
  if (!await checkinOn(slug)) return notFound()
  return json({ ok: true, desk: await createDesk({ eventSlug: slug, name: b.name }) })
}, { feature: 'checkin' })

post('/api/checkin/desks/active', async (req) => {
  if (!requireKind(await principal(req), 'admin')) return denied()
  const b = await req.json().catch(() => ({}))
  const row = await setDeskActive(b.id, b.active)
  return row ? json({ ok: true, desk: row }) : json({ ok: false, error: 'not_found' }, 404)
}, { feature: 'checkin' })
