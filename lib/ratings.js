// Talk ratings: 1 to 5 stars, tags from the event's list, an optional comment,
// accepted only from a pass that checked in to the talk.
//
// A phone queues a rating and sends it with its next sync, in no promised order
// relative to the check-in it depends on. The route stores scans first, so a
// rating in the same batch as its check-in is accepted. A rating for a talk with
// no `in` scan yet is NOT stored and NOT acknowledged (note `not_checked_in`):
// it stays queued on the phone and is accepted once the check-in has synced.
//
// What the phone is told for every rating it should drop from its queue is
// `{ session_key, rated_at }`: the rated_at the server now holds for that talk
// (or, for a rating that was never storable, the phone's own). The phone keeps a
// queued rating that is newer than that, so a re-rating made while the first
// was in flight is not lost. A later rated_at replaces an earlier one; an older
// one never replaces a newer one.
//
// Comments are attendee text. `summary` never carries them; `comments` returns
// them without registration ids, for the organiser's view.
import { db } from './db.js'
import { listAgenda, sessionMs } from './agenda.js'
import { liveMap } from './talks.js'
import { CLOCK_SLACK_MS, bounds } from './day.js'

export const DEFAULT_RATING_TAGS = ['Clear', 'Good demo', 'Learned something', 'Too fast', 'Too basic', 'Too advanced']
export const MAX_COMMENT = 600
const MIN_AT = Date.UTC(2000, 0, 1)
// A rating for a talk the pass never checked in to is kept waiting this long past the talk's end, then dropped.
export const GIVE_UP_MS = 6 * 3600_000
const toMs = (v) => (v == null ? null : new Date(v).getTime())

/** The tags an event offers: its `ratingTags`, else the defaults. */
export const ratingTagsOf = (rawEvent) => (Array.isArray(rawEvent?.ratingTags) ? rawEvent.ratingTags : DEFAULT_RATING_TAGS)

function ratedAtMs(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN
  return Number.isInteger(n) && n >= MIN_AT && n < 8.64e15 ? n : null
}

/**
 * Stores a batch of ratings for one verified pass (`registration` is `{ id, event_slug }`).
 * `tags` is the event's allowed list. Call after recordScans for the same batch.
 *
 * `acked` is what the phone may drop (stored, replaced, superseded, or malformed);
 * `results` has one `{ session_key, note }` per item: `ok`, `malformed`, `no_session`
 * or `not_checked_in` (the last is never in `acked`).
 *
 * @returns {Promise<{ acked: { session_key: string, rated_at: number|null }[], results: { session_key: string|null, note: string }[] }>}
 */
export async function recordRatings(registration, items, { tags = DEFAULT_RATING_TAGS, now = Date.now() } = {}) {
  const sql = db()
  const event = registration.event_slug
  const acked = []
  const results = []
  const list = Array.isArray(items) ? items : []
  if (!list.length) return { acked, results }

  const known = new Map((await listAgenda(event)).sessions.map((s) => [s.key, s]))
  const live = await liveMap(event)
  const checkedIn = new Set(
    (await sql`select distinct session_key from talk_scans where event_slug = ${event} and registration_id = ${registration.id} and action = 'in' and session_key is not null`)
      .map((r) => r.session_key),
  )
  const allowed = new Set(tags)
  const done = new Set()

  for (const item of list) {
    const key = item?.session_key
    if (typeof key !== 'string' || !key || key.length > 200) continue // nothing to acknowledge it by
    if (done.has(key)) continue
    done.add(key)
    const phoneAt = ratedAtMs(item.rated_at)
    const stars = item.stars
    if (phoneAt == null || !Number.isInteger(stars) || stars < 1 || stars > 5) {
      acked.push({ session_key: key, rated_at: phoneAt }); results.push({ session_key: key, note: 'malformed' }); continue
    }
    const session = known.get(key)
    if (!session) { acked.push({ session_key: key, rated_at: phoneAt }); results.push({ session_key: key, note: 'no_session' }); continue }
    if (!checkedIn.has(key)) {
      // Kept waiting (not echoed) until well after the talk, in case the check-in is still on a phone; then final.
      const end = bounds(sessionMs(session), live[key]).end
      if (now > end + GIVE_UP_MS) { acked.push({ session_key: key, rated_at: phoneAt }); results.push({ session_key: key, note: 'not_checked_in_final' }) }
      else results.push({ session_key: key, note: 'not_checked_in' })
      continue
    }

    const at = phoneAt > now + CLOCK_SLACK_MS ? now : phoneAt
    const picked = [...new Set((Array.isArray(item.tags) ? item.tags : []).filter((t) => typeof t === 'string' && allowed.has(t)))]
    const comment = (typeof item.comment === 'string' ? Array.from(item.comment.trim()).slice(0, MAX_COMMENT).join('').trim() : '') || null
    await sql`
      insert into talk_ratings (event_slug, registration_id, session_key, stars, tags, comment, rated_at)
      values (${event}, ${registration.id}, ${key}, ${stars}, ${picked}, ${comment}, ${new Date(at).toISOString()})
      on conflict (event_slug, registration_id, session_key) do update
        set stars = excluded.stars, tags = excluded.tags, comment = excluded.comment,
            rated_at = excluded.rated_at, received_at = now()
        where talk_ratings.rated_at < excluded.rated_at`
    const [row] = await sql`select rated_at from talk_ratings where event_slug = ${event} and registration_id = ${registration.id} and session_key = ${key}`
    // A clamped time is stored as now, but the phone is told its own, so its ack matches what it sent.
    acked.push({ session_key: key, rated_at: at === phoneAt ? toMs(row.rated_at) : phoneAt })
    results.push({ session_key: key, note: 'ok' })
  }
  return { acked, results }
}

/** One pass's own ratings at one event. */
export async function ratingsFor(registrationId, eventSlug) {
  const rows = await db()`
    select session_key, stars, tags, comment, rated_at from talk_ratings
    where event_slug = ${eventSlug} and registration_id = ${registrationId} order by rated_at, session_key`
  return rows.map((r) => ({ session_key: r.session_key, stars: r.stars, tags: r.tags || [], comment: r.comment, rated_at: toMs(r.rated_at) }))
}

/**
 * Every confirmed, countable session with its rating figures, by start time. Only confirmed registrations count.
 * `checked_in` is the denominator: distinct passes with an `in` scan to the session.
 * `mean` is null with no ratings, else rounded to 2 decimals. `tags` counts used tags only.
 * No comments here.
 *
 * @returns {Promise<{ session_key: string, title: string, ratings: number, checked_in: number, mean: number|null, tags: Record<string, number> }[]>}
 */
export async function summary(eventSlug) {
  const sql = db()
  const sessions = (await listAgenda(eventSlug)).sessions.filter((s) => s.countable)
  const ins = await sql`
    select s.session_key, count(distinct s.registration_id)::int as n
    from talk_scans s join registrations r on r.id = s.registration_id
    where s.event_slug = ${eventSlug} and s.action = 'in' and s.session_key is not null and r.status = 'confirmed'
    group by s.session_key`
  const rated = await sql`
    select t.session_key, t.stars, t.tags from talk_ratings t join registrations r on r.id = t.registration_id
    where t.event_slug = ${eventSlug} and r.status = 'confirmed'`
  const checked = new Map(ins.map((r) => [r.session_key, r.n]))
  return sessions.map((s) => {
    const mine = rated.filter((r) => r.session_key === s.key)
    const tags = {}
    for (const r of mine) for (const t of r.tags || []) tags[t] = (tags[t] || 0) + 1
    const mean = mine.length ? Math.round((mine.reduce((a, r) => a + r.stars, 0) / mine.length) * 100) / 100 : null
    return { session_key: s.key, title: s.title, ratings: mine.length, checked_in: checked.get(s.key) || 0, mean, tags }
  })
}

/** What attendees wrote for one session, without who wrote it: `{ stars, comment }[]`. */
export async function comments(eventSlug, sessionKey) {
  const rows = await db()`
    select stars, comment from talk_ratings
    where event_slug = ${eventSlug} and session_key = ${sessionKey} and comment is not null order by rated_at, stars`
  return rows.map((r) => ({ stars: r.stars, comment: r.comment }))
}
