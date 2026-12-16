// The scanning endpoints — the only ones a volunteer's phone talks to.
import { get, post, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { recordScans, lookup, GUIDANCE, STATUS } from '../../scanning.js'
import { db } from '../../db.js'
import { eventFrom } from '../event.js'

const deny = () => json({ ok: false, error: 'unauthorized' }, 401)

// What this station is and what it may record, so the scanner can label itself
// and show only the buttons it is allowed to press.
get('/api/scan/config', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const e = await eventFrom(url, null, 'scanKinds', who.station?.event_slug)
  if (e.response) return e.response
  const allowed = who.station?.allowed_kinds?.length ? who.station.allowed_kinds : null
  return json({
    ok: true,
    station: who.name,
    event: e.view.event.title,
    eventSlug: e.slug,
    kinds: (e.view.scanKinds || [])
      .filter((k) => !allowed || allowed.includes(k.id))
      .map((k) => ({ id: k.id, label: k.label, group: k.group })),
    statusText: STATUS,
    guidance: GUIDANCE,
  })
}, { feature: 'scanKinds' })

// Badge lost, code forgotten — find them by name rather than turning them away.
get('/api/scan/search', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const e = await eventFrom(url, null, 'scanKinds', who.station?.event_slug)
  if (e.response) return e.response
  const q = (url.searchParams.get('q') || '').trim()
  if (q.length < 2) return json({ ok: true, results: [] })
  const sql = db()
  const term = `%${q.toLowerCase()}%`
  const results = await sql`
    select p.code, p.name, t.name as team_name
    from participants p left join teams t on t.id = p.team_id
    where p.event_slug = ${e.slug}
      and (lower(p.name) like ${term} or lower(p.code) like ${term} or lower(p.email) like ${term})
    order by p.name limit 8`
  return json({ ok: true, results })
}, { feature: 'scanKinds' })

// Look somebody up without recording anything.
/**
 * The whole roster, small enough to keep on the device.
 *
 * `/api/scan/search` asks the database on every keystroke, which is exactly the
 * wrong shape for the moment it is needed: bright sun defeats the camera, the
 * volunteer starts typing a name, and the venue wifi has gone. A search that
 * needs the network cannot answer then.
 *
 * So the scanner downloads this once when a station token is accepted and
 * searches it locally for the rest of the day. Fields are one letter because
 * this is sent to a phone on bad signal and the roster is the largest thing it
 * ever fetches — c/n/t rather than code/name/team is a third off the payload.
 *
 * It is behind a station token, and it IS the roster: every name and team at
 * the event. That is what a volunteer at a desk legitimately needs, and it is
 * also why a station token is not an admin token.
 */
get('/api/scan/roster', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const e = await eventFrom(url, null, 'scanKinds', who.station?.event_slug)
  if (e.response) return e.response
  const sql = db()
  const rows = await sql`
    select p.code as c, p.name as n, coalesce(t.name, '') as t
    from participants p left join teams t on t.id = p.team_id
    where p.event_slug = ${e.slug} and p.status = 'active'
    order by p.code`
  return json({ ok: true, roster: rows })
}, { feature: 'scanKinds' })

get('/api/scan/lookup', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const e = await eventFrom(url, null, 'scanKinds', who.station?.event_slug)
  if (e.response) return e.response
  const person = await lookup(url.searchParams.get('c') || '', { eventSlug: e.slug })
  return person ? json({ ok: true, person }) : json({ ok: false, error: 'unknown_code' }, 404)
}, { feature: 'scanKinds' })

// Record a batch. Takes an array because the scanner is offline-first: it
// queues locally and uploads whenever connectivity returns, which may be many
// at once and may repeat a batch already sent.
post('/api/scan', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const body = await req.json().catch(() => ({}))
  const items = Array.isArray(body.scans) ? body.scans : []
  if (!items.length) return json({ ok: false, error: 'no_scans' }, 400)
  if (items.length > 200) return json({ ok: false, error: 'batch_too_large' }, 400)
  const e = await eventFrom(url, body, 'scanKinds', who.station?.event_slug)
  if (e.response) return e.response
  const station = who.station || { name: who.name, allowed_kinds: [] }
  const results = await recordScans(station, items, { eventSlug: e.slug })
  return json({ ok: true, results })
}, { feature: 'scanKinds' })
