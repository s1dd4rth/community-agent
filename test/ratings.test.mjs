// Talk ratings: only from passes that checked in to the talk, in any batch order.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { upsertAgenda } from '../lib/agenda.js'
import { hallCode } from '../lib/talks.js'
import { passSig } from '../lib/checkin.js'
import { summary, comments, DEFAULT_RATING_TAGS } from '../lib/ratings.js'
import { eventErrors } from '../lib/config.js'
import { recordRatings, GIVE_UP_MS } from '../lib/ratings.js'

const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
}
const q = await import('../src/lib/dayQueue.js')

const EVENT = 'example-conf-27'
const cfg = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [
    { slug: EVENT, type: 'conference', title: 'Example Conf', start: '2027-03-14', agenda: { halls: [{ key: 'main', name: 'Main Hall' }], sessions: [{ hall: 'main', start: '10:00', end: '10:45', title: 'Talk' }] } },
    { slug: 'example-off-27', type: 'conference', title: 'No Ratings', start: '2027-05-01', modules: { ratings: false }, agenda: { halls: [{ key: 'main', name: 'Main Hall' }], sessions: [{ hall: 'main', start: '10:00', end: '10:45', title: 'Talk' }] } },
  ],
}
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')

const MIN0 = 60_000
const OFF = 'example-off-27'
const T0 = Math.floor(Date.now() / MIN0) * MIN0 - 3 * 3600_000 // the talk ended about two hours ago, inside the 6-hour wait

const MIN = 60_000
const inCode = hallCode(EVENT, 'main', 'in')
const inCodeOff = hallCode(OFF, 'main', 'in')
let pg, reg
const regs = []

before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(cfg)
})
beforeEach(async () => {
  await pg.exec('truncate talk_ratings; truncate talk_scans; truncate session_live; truncate sessions; truncate halls; truncate registrations cascade')
  const agenda = {
    halls: [{ key: 'main', name: 'Main Hall' }],
    sessions: [
      { key: 'a', hall_key: 'main', starts_at: T0, ends_at: T0 + 45 * MIN, title: 'Talk one' },
      { key: 'b', hall_key: 'main', starts_at: T0 + 60 * MIN, ends_at: T0 + 105 * MIN, title: 'Talk two' },
    ],
  }
  await upsertAgenda(EVENT, agenda)
  await upsertAgenda(OFF, agenda)
  regs.length = 0
  for (const n of ['one', 'two', 'three']) {
    regs.push((await pg.query('insert into registrations (email, name, event_slug) values ($1, $2, $3) returning id', [`${n}@example.org`, `Person ${n}`, EVENT])).rows[0])
  }
  reg = regs[0]
})

const auth = (r) => ({ Authorization: `Bearer ${r.id}.${passSig(r.id)}` })
const sync = async (body, r = reg) => (await handle(new Request('https://example.org/api/day/sync', {
  method: 'POST',
  headers: { ...auth(r), 'content-type': 'application/json' },
  body: JSON.stringify(body),
}))).json()
const checkIn = (id = 'scan-in-0001', at = T0 + MIN, code = inCode) => ({ id, code, at })
const rating = (over = {}) => ({ session_key: 'a', stars: 4, tags: ['Clear'], comment: 'Nice', rated_at: T0 + 50 * MIN, ...over })
const stored = async () => (await pg.query('select * from talk_ratings order by session_key')).rows

test('a rating in the same batch as its check-in is stored', async () => {
  const out = await sync({ scans: [checkIn()], ratings: [rating()] })
  assert.deepEqual(out.stored.ratings, [{ session_key: 'a', rated_at: T0 + 50 * MIN }])
  const rows = await stored()
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].stars, rows[0].tags, rows[0].comment], [4, ['Clear'], 'Nice'])
  assert.equal(out.ratings[0].stars, 4, "the reply carries the pass's own ratings")
})

test('a rating before the check-in, in a later batch, is refused then accepted after the check-in syncs', async () => {
  const first = await sync({ ratings: [rating()] })
  assert.deepEqual(first.stored.ratings, [], 'not acknowledged, so the phone keeps it queued')
  assert.ok(first.results.some((r) => r.kind === 'rating' && r.session_key === 'a' && r.note === 'not_checked_in'))
  assert.equal((await stored()).length, 0)
  const second = await sync({ scans: [checkIn()], ratings: [rating()] })
  assert.equal(second.stored.ratings.length, 1)
  assert.equal((await stored()).length, 1)
})

test('an older rating does not replace a newer one', async () => {
  await sync({ scans: [checkIn()], ratings: [rating({ stars: 5, rated_at: T0 + 60 * MIN })] })
  const out = await sync({ ratings: [rating({ stars: 1, rated_at: T0 + 55 * MIN })] })
  assert.equal((await stored())[0].stars, 5)
  assert.deepEqual(out.stored.ratings, [{ session_key: 'a', rated_at: T0 + 60 * MIN }], 'echoes what the server holds, so the stale one leaves the queue')
  await sync({ ratings: [rating({ stars: 2, rated_at: T0 + 70 * MIN })] })
  assert.equal((await stored())[0].stars, 2, 'a later one replaces')
})

test('summary carries its denominator', async () => {
  await sync({ scans: [checkIn('scan-in-0001')], ratings: [rating({ stars: 5, tags: ['Clear', 'Good demo'] })] }, regs[0])
  await sync({ scans: [checkIn('scan-in-0002')], ratings: [rating({ stars: 4, tags: ['Clear'], comment: 'private words' })] }, regs[1])
  await sync({ scans: [checkIn('scan-in-0003')] }, regs[2])
  const s = await summary(EVENT)
  assert.deepEqual(s.map((x) => x.session_key), ['a', 'b'], 'every countable session, by start')
  assert.deepEqual(s[0], { session_key: 'a', title: 'Talk one', ratings: 2, checked_in: 3, mean: 4.5, tags: { Clear: 2, 'Good demo': 1 } })
  assert.deepEqual([s[1].ratings, s[1].checked_in, s[1].mean, s[1].tags], [0, 0, null, {}])
  assert.doesNotMatch(JSON.stringify(s), /private words/, 'no comments in the summary')
  const c = await comments(EVENT, 'a')
  assert.deepEqual(c.map((x) => Object.keys(x).sort().join()), ['comment,stars', 'comment,stars'])
})

test('an unknown tag is dropped, a 7-star rating is refused', async () => {
  const out = await sync({
    scans: [checkIn()],
    ratings: [rating({ tags: ['Clear', 'Made up', 'Clear'], comment: `  ${'x'.repeat(700)}  ` }), rating({ session_key: 'b', stars: 7 })],
  })
  const rows = await stored()
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].tags, ['Clear'])
  assert.equal(rows[0].comment.length, 600)
  assert.ok(out.results.some((r) => r.session_key === 'b' && r.note === 'malformed'))
  assert.ok(out.stored.ratings.some((r) => r.session_key === 'b'), 'a malformed rating is dropped from the phone queue')
})

test('a rated_at far in the future is clamped to now; one before 2000 is malformed', async () => {
  const far = Date.now() + 3600_000
  const out = await sync({ scans: [checkIn()], ratings: [rating({ rated_at: far })] })
  assert.ok((await stored())[0].rated_at.getTime() <= Date.now() + 1000, 'stored as now')
  assert.equal(out.stored.ratings[0].rated_at, far, 'the phone is told its own time')
  const bad = await sync({ ratings: [rating({ rated_at: 5 })] })
  assert.ok(bad.results.some((r) => r.note === 'malformed'))
})

test('ratings off: acknowledged and dropped, nothing stored, no tags offered', async () => {
  const on = await (await handle(new Request('https://example.org/api/day', { headers: auth(reg) }))).json()
  assert.deepEqual(on.event.ratingTags, DEFAULT_RATING_TAGS)
  const other = (await pg.query("insert into registrations (email, name, event_slug) values ('x@example.org', 'Off', $1) returning id", [OFF])).rows[0]
  const day = await (await handle(new Request('https://example.org/api/day', { headers: auth(other) }))).json()
  assert.equal(day.event.ratingTags, null)
  const out = await sync({ scans: [checkIn('scan-off-0001', T0 + MIN, inCodeOff)], ratings: [rating()] }, other)
  assert.deepEqual(out.stored.ratings, [{ session_key: 'a', rated_at: null }])
  assert.equal((await stored()).length, 0)
})

test('ratingTags in the config: 1 to 12 non-empty strings of up to 30 characters', () => {
  const errs = (ratingTags) => eventErrors({ ...cfg, events: [{ ...cfg.events[0], ratingTags }] })
  assert.deepEqual(errs(['Clear']), [])
  assert.deepEqual(errs(undefined), [])
  for (const bad of [[], 'Clear', [''], [7], ['x'.repeat(31)], Array.from({ length: 13 }, (_, i) => `t${i}`)]) {
    assert.match(errs(bad).join('\n'), /ratingTags/, JSON.stringify(bad))
  }
})

test('a fast phone clock: the rating is sent once and the queue is empty afterwards', async () => {
  store.clear(); q.setEvent(EVENT)
  const at = Date.now() + 10 * MIN
  q.enqueueRating({ session_key: 'a', stars: 5, tags: [], comment: '', rated_at: at })
  const out = await sync({ scans: [checkIn()], ratings: q.pending().ratings })
  assert.ok((await stored())[0].rated_at.getTime() < at, 'stored as the clamped time')
  q.acknowledge(out.stored)
  assert.deepEqual(q.pending().ratings, [])
})

test('not_checked_in waits until 6 hours after the talk ends, then is final and echoed', async () => {
  const end = T0 + 45 * MIN
  const r = { id: reg.id, event_slug: EVENT }
  const before6 = await recordRatings(r, [rating()], { now: end + GIVE_UP_MS - MIN })
  assert.deepEqual(before6.acked, [])
  assert.equal(before6.results[0].note, 'not_checked_in')
  const after6 = await recordRatings(r, [rating()], { now: end + GIVE_UP_MS + MIN })
  assert.deepEqual(after6.acked, [{ session_key: 'a', rated_at: T0 + 50 * MIN }])
  assert.equal(after6.results[0].note, 'not_checked_in_final')
  assert.equal((await stored()).length, 0)
})

test('the 6 hours run from the real end when a hall manager stamped one', async () => {
  const r = { id: reg.id, event_slug: EVENT }
  await pg.query("insert into session_live (event_slug, session_key, started_at, ended_at) values ($1, 'a', $2, $3)", [EVENT, new Date(T0).toISOString(), new Date(T0 + 80 * MIN).toISOString()])
  const out = await recordRatings(r, [rating()], { now: T0 + 80 * MIN + GIVE_UP_MS - MIN })
  assert.equal(out.results[0].note, 'not_checked_in')
})

test('an in for a different talk, or a scan with no session, does not allow a rating', async () => {
  const r = { id: reg.id, event_slug: EVENT }
  await pg.query("insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via) values ('s-other-01', $1, $2, 'main', 'b', 'in', now(), 'pass')", [EVENT, reg.id])
  await pg.query("insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via) values ('s-null-001', $1, $2, 'main', null, 'in', now(), 'pass')", [EVENT, reg.id])
  const out = await recordRatings(r, [rating()], { now: T0 + 50 * MIN })
  assert.equal(out.results[0].note, 'not_checked_in')
  assert.equal((await stored()).length, 0)
})

test('one person with two in scans counts once in checked_in', async () => {
  await sync({ scans: [checkIn('scan-in-0001'), checkIn('scan-in-0002', T0 + 2 * MIN)] })
  assert.equal((await summary(EVENT))[0].checked_in, 1)
})

test('a rating for a withdrawn session is acked as no_session', async () => {
  await pg.query("update sessions set status = 'withdrawn' where event_slug = $1 and key = 'a'", [EVENT])
  const out = await recordRatings({ id: reg.id, event_slug: EVENT }, [rating()], { now: T0 + 50 * MIN })
  assert.equal(out.results[0].note, 'no_session')
  assert.equal(out.acked.length, 1)
})

test('rated_at must be a whole number of milliseconds; comments are cut by characters', async () => {
  const r = { id: reg.id, event_slug: EVENT }
  await sync({ scans: [checkIn()] })
  const frac = await recordRatings(r, [rating({ rated_at: T0 + 50 * MIN + 0.5 })], { now: T0 + 60 * MIN })
  assert.equal(frac.results[0].note, 'malformed')
  await recordRatings(r, [rating({ comment: '😀'.repeat(700) })], { now: T0 + 60 * MIN })
  assert.equal(Array.from((await stored())[0].comment).length, 600)
})

test('summary leaves out the check-in and rating of an unconfirmed registration', async () => {
  await sync({ scans: [checkIn()], ratings: [rating({ stars: 4 })] })
  await pg.query("update registrations set status = 'pending' where id = $1", [regs[1].id])
  await pg.query("insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via) values ('s-unconf-01', $1, $2, 'main', 'a', 'in', now(), 'pass')", [EVENT, regs[1].id])
  await pg.query("insert into talk_ratings (event_slug, registration_id, session_key, stars, tags, rated_at) values ($1, $2, 'a', 1, '{Slow}', now())", [EVENT, regs[1].id])
  const a = (await summary(EVENT)).find((s) => s.session_key === 'a')
  assert.equal(a.checked_in, 1)
  assert.equal(a.ratings, 1)
  assert.equal(a.mean, 4)
  assert.deepEqual(a.tags, { Clear: 1 })
})
