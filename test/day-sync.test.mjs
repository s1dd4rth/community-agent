// The day app's API: the pass signs in, a phone's queue syncs, and the server's
// history comes back whole. Plus the pass page's link into the app.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { upsertAgenda } from '../lib/agenda.js'
import { hallCode } from '../lib/talks.js'
import { passSig } from '../lib/checkin.js'
import { buildId } from '../lib/build-id.js'

const EVENT = 'example-conf-27'
const MEETUP = 'example-meetup-27'
const cfg = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [
    { slug: EVENT, type: 'conference', title: 'Example Conf', start: '2027-03-14', agenda: { halls: [{ key: 'main', name: 'Main Hall' }], sessions: [{ hall: 'main', start: '10:00', end: '10:45', title: 'Talk' }] } },
    { slug: MEETUP, type: 'meetup', title: 'Example Meetup', start: '2027-04-10', venue: 'Example Hall' },
  ],
}
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')

const ORIGIN = 'https://example.org'
const T0 = Date.parse('2026-03-14T04:30:00Z') // past, so the phone clock is not clamped
const MIN = 60_000
const agenda = {
  halls: [{ key: 'main', name: 'Main Hall' }],
  sessions: [{ key: 'a', hall_key: 'main', starts_at: T0, ends_at: T0 + 45 * MIN, title: 'Talk one' }],
}
const inCode = hallCode(EVENT, 'main', 'in')
let pg, reg, meetupReg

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
  await pg.exec('truncate talk_ratings; delete from talk_scans; delete from session_live; delete from sessions; delete from halls; delete from registrations')
  await upsertAgenda(EVENT, agenda)
  reg = (await pg.query(`insert into registrations (email, name, event_slug) values ('a@example.org', 'Asha Test', $1) returning id`, [EVENT])).rows[0]
  meetupReg = (await pg.query(`insert into registrations (email, name, event_slug) values ('b@example.org', 'Bo Test', $1) returning id`, [MEETUP])).rows[0]
})

const bearer = (r) => `Bearer ${r.id}.${passSig(r.id)}`
const call = (method, path, { auth, body } = {}) => handle(new Request(ORIGIN + path, {
  method,
  headers: { ...(auth ? { Authorization: auth } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
}))
const sync = async (body, r = reg) => (await call('POST', '/api/day/sync', { auth: bearer(r), body })).json()
const items = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `scan-${String(from + i).padStart(6, '0')}`, code: inCode, at: T0 + i * MIN }))

test('sync twice with the same 40 scans stores 40', async () => {
  const batch = items(40)
  const first = await sync({ scans: batch })
  assert.equal(first.ok, true)
  assert.equal(first.stored.scans.length, 40)
  const second = await sync({ scans: batch })
  assert.deepEqual(second.stored.scans, batch.map((s) => s.id))
  assert.equal(second.scans.length, 40)
  assert.equal((await pg.query('select count(*)::int as n from talk_scans')).rows[0].n, 40)
  assert.equal(second.build, buildId(), 'the sync reports the same build id as the x-build header')
})

test('a phone with empty storage gets its history back', async () => {
  await sync({ scans: items(3) })
  const back = await sync({ scans: [] })
  assert.deepEqual(back.scans.map((s) => s.id), items(3).map((s) => s.id))
  assert.equal(back.scans[0].at, T0)
  assert.equal(back.scans[0].action, 'in')
  const day = await (await call('GET', '/api/day', { auth: bearer(reg) })).json()
  assert.equal(day.scans.length, 3)
  assert.deepEqual(day.event, { slug: EVENT, title: 'Example Conf', timezone: 'Asia/Kolkata', ratingTags: ['Clear', 'Good demo', 'Learned something', 'Too fast', 'Too basic', 'Too advanced'], missedScans: true })
  assert.deepEqual(day.halls.map((h) => h.key), ['main'])
  assert.equal(day.sessions[0].starts_at, T0)
  assert.equal(day.me.name, 'Asha Test')
  assert.deepEqual(day.extras, [])
  assert.deepEqual(day.live, {})
})

test('ratings and missed reports are acknowledged and echoed; via and hall are never read from the body', async () => {
  const out = await sync({
    scans: [{ id: 'scan-via-0001', at: T0, via: 'crew', hall: 'main', action: 'in' }],
    ratings: [{ session_key: 'a', stars: 5 }],
    missed: [{ id: 'missed-0001', session_key: 'a' }],
  })
  assert.deepEqual(out.stored.ratings, [{ session_key: 'a', rated_at: null }], 'malformed (no rated_at) is dropped by key')
  assert.deepEqual(out.stored.missed, ['missed-0001'])
  assert.equal(out.results[0].note, 'unsigned')
  assert.equal((await pg.query('select count(*)::int as n from talk_scans')).rows[0].n, 0)
})

test('a signed code for hall A is stored as pass and hall A, whatever via and hall the item claims', async () => {
  await pg.query("insert into halls (event_slug, key, name, position) values ($1, 'side', 'Side Hall', 1)", [EVENT])
  await sync({ scans: [{ id: 'scan-claim-01', code: inCode, at: T0, via: 'crew', hall_key: 'side', hall: 'side' }] })
  const rows = (await pg.query("select via, hall_key from talk_scans where id = 'scan-claim-01'")).rows
  assert.deepEqual(rows, [{ via: 'pass', hall_key: 'main' }])
})

test('GET /api/day is 200 with speakers off, against a schema with no speakers tables', async () => {
  const conf = { ...cfg, events: [{ ...cfg.events[0], slug: 'no-speakers-27', modules: { speakers: false } }] }
  const saved = process.env.COMMUNITY_CONFIG_JSON
  const pg2 = new PGlite()
  const bind = (db) => _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await db.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await db.query(text, vals)).rows
  })
  bind(pg2)
  try {
    process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(conf)
    await ensureForConfig(conf)
    assert.equal((await pg2.query("select to_regclass('speakers') as t")).rows[0].t, null)
    const r = (await pg2.query("insert into registrations (email, name, event_slug) values ('c@example.org', 'Cy Test', 'no-speakers-27') returning id")).rows[0]
    const res = await call('GET', '/api/day', { auth: bearer(r) })
    assert.equal(res.status, 200)
    assert.deepEqual((await res.json()).speakers, [])
  } finally {
    process.env.COMMUNITY_CONFIG_JSON = saved
    bind(pg)
  }
})

test('a bad pass signature is 401, a pass for a meetup without talkCheckin is 404', async () => {
  for (const auth of [undefined, 'Bearer nonsense', `Bearer ${reg.id}.0000000000000000`, `Bearer ${meetupReg.id}.0000000000000000`]) {
    const r = await call('GET', '/api/day', { auth })
    assert.equal(r.status, 401)
    assert.deepEqual(await r.json(), { ok: false, error: 'unauthorized' })
  }
  assert.equal((await call('GET', '/api/day', { auth: bearer(meetupReg) })).status, 404)
  assert.equal((await call('POST', '/api/day/sync', { auth: bearer(meetupReg), body: { scans: [] } })).status, 404)
})

test('the pass page links to the day app only for a talkCheckin event', async () => {
  const conf = await (await call('GET', `/pass?r=${reg.id}&s=${passSig(reg.id)}`)).text()
  assert.match(conf, /Talks and ratings/)
  assert.ok(conf.includes(`/day?r=${reg.id}&amp;s=${passSig(reg.id)}`) || conf.includes(`/day?r=${reg.id}&s=${passSig(reg.id)}`))
  const meetup = await (await call('GET', `/pass?r=${meetupReg.id}&s=${passSig(meetupReg.id)}`)).text()
  assert.doesNotMatch(meetup, /Talks and ratings/)
})

test('R30: a cancelled registration is 404 not_found on the day app, like a pass for another event', async () => {
  await pg.query(`update registrations set status = 'cancelled' where id = $1`, [reg.id])
  const day = await call('GET', '/api/day', { auth: bearer(reg) })
  assert.equal(day.status, 404)
  assert.equal((await day.json()).error, 'not_found')
  const s = await call('POST', '/api/day/sync', { auth: bearer(reg), body: { scans: items(1) } })
  assert.equal(s.status, 404)
  assert.equal((await pg.query('select count(*)::int as n from talk_scans')).rows[0].n, 0)
})
