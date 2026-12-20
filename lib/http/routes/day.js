// The day app's API: what an attendee's phone reads and syncs on conference day.
//
// The credential is the pass itself, `Authorization: Bearer <registrationId>.<sig>`,
// the same signature the pass link carries (lib/checkin.js). The event is the
// registration's own, never named by the caller, and an event with talkCheckin
// off answers 404 whatever the pass says.
//
// A sync is idempotent: a phone that retries a batch after a timeout, or comes
// back with empty storage, always gets the server's full list of its scans, so
// the phone merges rather than trusts its own copy. Scans are always recorded as
// coming from a pass (`via: 'pass'`) and only signed hall codes are stored;
// neither `via` nor a hall is ever read from the body.
//
// Ratings are stored by lib/ratings.js after the batch's scans (so a rating sent with
// its own check-in is accepted), and only when the event has the ratings module: with it
// off they are acknowledged and dropped. A rating for a talk the pass has not checked in
// to is NOT echoed in `stored.ratings`, so it stays queued on the phone; the others are
// echoed as `{ session_key, rated_at }`.
//
// Missed-scan reports (lib/missed.js) are stored when the event has the missedScans module, and
// every id is echoed in `stored.missed` whatever became of it; why one was not stored is in
// `results` (`kind: 'missed'`). With the module off they are acknowledged and dropped (note `off`).
// `reports` is the pass's own open reports, so the phone can say they are waiting for the organisers.
import { get, post, json } from '../router.js'
import { passValid, passFor } from '../../checkin.js'
import { loadSiteConfig } from '../../config.js'
import { db } from '../../db.js'
import { resolveModules } from '../../features.js'
import { listAgenda } from '../../agenda.js'
import { listSpeakers } from '../../speakers.js'
import { recordScans, scansFor, liveMap } from '../../talks.js'
import { recordRatings, ratingsFor, ratingTagsOf } from '../../ratings.js'
import { report, openFor } from '../../missed.js'
import { buildId } from '../../build-id.js'

const MAX_ITEMS = 200
const denied = () => json({ ok: false, error: 'unauthorized' }, 401)
const notFound = () => json({ ok: false, error: 'not_found' }, 404)
const toMs = (v) => (v == null ? null : new Date(v).getTime())

/** The registration a pass header names, or null. Splits on the FIRST dot. */
async function whoIs(req) {
  const m = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)
  if (!m) return null
  const dot = m[1].indexOf('.')
  if (dot < 1) return null
  const id = m[1].slice(0, dot)
  if (!passValid(id, m[1].slice(dot + 1))) return null
  const reg = await passFor(id)
  if (!reg) return null
  // R30: only a confirmed registration uses the day app, the same as the crew scan. A cancelled
  // one gets the not-found a pass for another event gets.
  const status = (await db()`select status from registrations where id = ${reg.id}`)[0]?.status
  return { ...reg, confirmed: status === 'confirmed' }
}

// The event, if it has talk check-in on (resolved from the config as it is now).
async function dayEvent(slug) {
  const config = await loadSiteConfig()
  const raw = (config?.events || []).find((e) => e.slug === slug)
  if (!raw) return null
  let modules
  try {
    modules = resolveModules(raw.type || 'meetup', raw.modules)
    if (!modules.talkCheckin) return null
  } catch { return null }
  const ratingsOn = Boolean(modules.ratings)
  const missedOn = Boolean(modules.missedScans)
  const ratingTags = ratingsOn ? ratingTagsOf(raw) : null
  return {
    event: { slug, title: raw.title || slug, timezone: raw.timezone ?? config.timezone ?? 'UTC', ratingTags, missedScans: missedOn },
    speakersOn: Boolean(modules.speakers),
    ratingsOn,
    missedOn,
    ratingTags,
  }
}

const scanRow = (s) => ({ id: s.id, hall_key: s.hall_key, session_key: s.session_key, action: s.action, at: s.scanned_at, note: s.note, via: s.via })

async function snapshot(reg, event) {
  const [{ halls, sessions }, scans, live] = await Promise.all([listAgenda(event.slug), scansFor(reg.id, event.slug), liveMap(event.slug)])
  return {
    halls: halls.map((h) => ({ key: h.key, name: h.name, place: h.place ?? null })),
    sessions: sessions.map((s) => ({ key: s.key, hall_key: s.hall_key, title: s.title, kind: s.kind, countable: s.countable, starts_at: toMs(s.starts_at), ends_at: toMs(s.ends_at) })),
    live,
    scans: scans.map(scanRow),
  }
}

get('/api/day', async (req) => {
  const reg = await whoIs(req)
  if (!reg) return denied()
  if (!reg.confirmed) return notFound()
  const found = await dayEvent(reg.event_slug)
  if (!found) return notFound()
  const { event, speakersOn, ratingsOn, missedOn } = found
  // The speakers tables exist only when some event has the feature on.
  const speakers = !speakersOn ? [] : (await listSpeakers(event.slug)).map((s) => ({ key: s.key, name: s.name, sessions: s.sessions }))
  const snap = await snapshot(reg, event)
  const ratings = ratingsOn ? await ratingsFor(reg.id, event.slug) : []
  const reports = missedOn ? await openFor(reg.id, event.slug) : []
  // `extras` is the one slot polls and announcements will share.
  return json({ ok: true, event, halls: snap.halls, sessions: snap.sessions, speakers, live: snap.live, me: { name: reg.name }, scans: snap.scans, ratings, reports, extras: [] })
}, { feature: 'talkCheckin' })

post('/api/day/sync', async (req) => {
  const reg = await whoIs(req)
  if (!reg) return denied()
  if (!reg.confirmed) return notFound()
  const found = await dayEvent(reg.event_slug)
  if (!found) return notFound()
  const { event, ratingsOn, ratingTags, missedOn } = found
  const body = await req.json().catch(() => null)
  const list = (k) => (Array.isArray(body?.[k]) ? body[k].slice(0, MAX_ITEMS) : [])
  const { stored, results } = await recordScans({ id: reg.id, event_slug: reg.event_slug }, list('scans'), { via: 'pass' })
  const sent = list('ratings')
  let ratings, ratingResults
  if (ratingsOn) {
    const out = await recordRatings({ id: reg.id, event_slug: reg.event_slug }, sent, { tags: ratingTags })
    ratings = out.acked
    ratingResults = out.results.filter((r) => r.note !== 'ok').map((r) => ({ kind: 'rating', ...r }))
  } else {
    // Ratings are off for this event: acknowledge and drop, whatever rated_at the phone has.
    ratings = sent.map((r) => r?.session_key).filter((k) => typeof k === 'string').map((k) => ({ session_key: k, rated_at: null }))
    ratingResults = []
  }
  const sentMissed = list('missed')
  let missed, missedResults
  if (missedOn) {
    const out = await report({ id: reg.id, event_slug: reg.event_slug }, sentMissed)
    missed = out.stored
    missedResults = out.results.filter((r) => r.note !== 'ok').map((r) => ({ kind: 'missed', ...r }))
  } else {
    // Missed-scan reports are off for this event: acknowledge and drop.
    missed = sentMissed.map((m) => m?.id).filter((id) => typeof id === 'string')
    missedResults = missed.map((id) => ({ kind: 'missed', id, session_key: null, note: 'off' }))
  }
  const snap = await snapshot(reg, event)
  const mine = ratingsOn ? await ratingsFor(reg.id, event.slug) : []
  const reports = missedOn ? await openFor(reg.id, event.slug) : []
  return json({ ok: true, stored: { scans: stored, ratings, missed }, results: [...results, ...ratingResults, ...missedResults], scans: snap.scans, ratings: mine, reports, live: snap.live, build: buildId() })
}, { feature: 'talkCheckin' })
