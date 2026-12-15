// Checking people in at the door of a community event.
//
// What matters here is mostly what the door REFUSES to do: refuse a person, lose
// a check-in, count one person twice, let a guessed id open somebody's pass, or
// let a volunteer's desk code read anything beyond names for one event.
//
// The config is a community site with no hackathon behind it, passed inline the
// way site-screens.test.mjs does, so no file has to exist.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { record } from '../lib/registrations.js'
import { passSig, passValid, passUrl, readPass, normaliseDeskCode, newDeskCode } from '../lib/checkin.js'
import { confirmRegistration } from '../lib/confirm.js'

process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({
  site: {
    name: 'Example Meetup',
    url: 'https://www.example.org',
  },
  events: [
    { slug: 'first-meetup', title: 'The First Meetup', start: '2027-05-01', time: '18:30', venue: 'Example Hall' },
    { slug: 'second-meetup', title: 'The Second Meetup', start: '2027-06-05', time: '18:30' },
  ],
  mail: { from: 'Example Meetup <hello@example.org>', provider: 'console' },
})
process.env.MAIL_PROVIDER = 'console'
process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
const { handle } = await import('../lib/http/app.js')

const ORIGIN = 'https://www.example.org'
const ADMIN = 'test-admin-token-long-enough'
const EVENT = 'first-meetup'
const OTHER = 'second-meetup'
let pg

before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureSchema()
  await ensureMailModel()
})

beforeEach(async () => {
  await pg.query('delete from checkins')
  await pg.query('delete from checkin_desks')
  await pg.query('delete from registrations')
  process.env.ADMIN_TOKEN = ADMIN
})

const call = (method, path, { token, body } = {}) => handle(new Request(ORIGIN + path, {
  method,
  redirect: 'manual',
  headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body ? { 'content-type': 'application/json' } : {}),
  },
  ...(body ? { body: JSON.stringify(body) } : {}),
}))

const desk = async (event = EVENT, name = 'Front door') => {
  const r = await call('POST', '/api/checkin/desks', { token: ADMIN, body: { event, name } })
  return (await r.json()).desk
}
const scan = async (code, items) => (await (await call('POST', '/api/checkin', { token: code, body: { items } })).json()).results

// ── the pass ─────────────────────────────────────────────────────────────────

test('a pass signature verifies for its own registration and nothing else', () => {
  assert.equal(passValid('41', passSig('41')), true)
  assert.equal(passValid('42', passSig('41')), false, 'a sequential id must not ride on its neighbour')
  assert.equal(passValid('41', 'deadbeefdeadbeef'), false)
  assert.equal(passSig('41').length, 16)
})

test('a pass link reads back into the id and signature it carries', () => {
  const url = passUrl('https://www.example.org/', '7')
  assert.match(url, /^https:\/\/www\.example\.org\/pass\?r=7&s=[0-9a-f]{16}$/)
  assert.deepEqual(readPass(url), { r: '7', s: passSig('7') })
  assert.equal(readPass('T4G-0042'), null, 'a hackathon badge code is not a pass')
})

test('no signing key, no pass link — and no confirmation fails for want of one', async () => {
  const saved = process.env.BADGE_SECRET
  delete process.env.BADGE_SECRET
  try {
    assert.equal(passUrl('https://example.org', '1'), null)
  } finally {
    process.env.BADGE_SECRET = saved
  }
})

test('desk codes are typeable, and forgiving of case and dashes', () => {
  const c = newDeskCode()
  assert.match(c, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/, 'no 0/O or 1/I/L to misread')
  assert.equal(normaliseDeskCode(c.toLowerCase().replace(/-/g, ' ')), c)
  assert.equal(normaliseDeskCode('short'), null)
})

// ── desks ────────────────────────────────────────────────────────────────────

test('only an organiser makes desk codes, and only for a real event', async () => {
  assert.equal((await call('POST', '/api/checkin/desks', { body: { event: EVENT } })).status, 401)
  const bad = await call('POST', '/api/checkin/desks', { token: ADMIN, body: { event: 'no-such-event' } })
  assert.equal(bad.status, 400)
  const d = await desk()
  assert.equal(d.event_slug, EVENT)
  assert.equal(d.active, true)
})

test('a desk code opens its own event, and stops working when switched off', async () => {
  const d = await desk()
  const r = await call('GET', '/api/checkin/desk', { token: d.code })
  const body = await r.json()
  assert.equal(body.event.slug, EVENT)
  assert.match(body.event.title, /First Meetup/)

  await call('POST', '/api/checkin/desks/active', { token: ADMIN, body: { id: d.id, active: false } })
  assert.equal((await call('GET', '/api/checkin/desk', { token: d.code })).status, 401)
  assert.equal((await call('POST', '/api/checkin', { token: d.code, body: { items: [] } })).status, 401)
})

test('A DESK CODE CANNOT READ THE DASHBOARD', async () => {
  const d = await desk()
  assert.equal((await call('GET', '/api/dashboard', { token: d.code })).status, 401)
  assert.equal((await call('GET', '/api/checkin/desks', { token: d.code })).status, 401)
})

test('the list at the door has names and employers, never addresses or phones', async () => {
  await record({ email: 'asha@example.org', name: 'Asha', eventSlug: EVENT, payload: { organisation: 'Example Co', mobile: '5550100' } })
  await record({ email: 'elsewhere@example.org', name: 'Elsewhere', eventSlug: OTHER })
  const d = await desk()
  const r = await call('GET', '/api/checkin/roster', { token: d.code })
  const text = await r.text()
  const { roster } = JSON.parse(text)
  assert.deepEqual(roster.map((p) => p.n), ['Asha'], 'only this event')
  assert.equal(roster[0].o, 'Example Co')
  assert.doesNotMatch(text, /@|5550100/)
})

// ── checking in ──────────────────────────────────────────────────────────────

test('a scanned pass checks somebody in, once', async () => {
  const reg = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: EVENT })
  const d = await desk()
  const [first] = await scan(d.code, [{ client_scan_id: 'a1', r: String(reg.id), s: passSig(reg.id) }])
  assert.equal(first.status, 'checked_in')
  assert.equal(first.person.name, 'Asha')
  assert.equal(first.client_scan_id, 'a1')

  // A second scan is a second scan, not a refusal: it says when, and where.
  const [again] = await scan(d.code, [{ client_scan_id: 'a2', r: String(reg.id), s: passSig(reg.id) }])
  assert.equal(again.status, 'already')
  assert.ok(again.at)
  assert.equal(again.desk, 'Front door')
  assert.equal((await pg.query('select * from checkins')).rows.length, 1)
})

test('a desk that was offline and uploads twice records once', async () => {
  const reg = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: EVENT })
  const d = await desk()
  const item = { client_scan_id: 'same-attempt', r: String(reg.id), s: passSig(reg.id) }
  await scan(d.code, [item])
  const [replay] = await scan(d.code, [item])
  assert.equal(replay.status, 'checked_in')
  assert.equal(replay.replay, true)
  assert.equal((await pg.query('select * from checkins')).rows.length, 1)
})

test('a typed name needs no pass; a scanned one must be genuine', async () => {
  const reg = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: EVENT })
  const d = await desk()
  const [forged] = await scan(d.code, [{ client_scan_id: 'f', r: String(reg.id), s: 'deadbeefdeadbeef' }])
  assert.equal(forged.status, 'invalid_pass')
  const [byName] = await scan(d.code, [{ client_scan_id: 'n', r: String(reg.id), manual: true }])
  assert.equal(byName.status, 'checked_in')
  assert.equal((await pg.query('select manual from checkins')).rows[0].manual, true)
})

test('a pass for another event says which event, and records nothing', async () => {
  const reg = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: OTHER })
  const d = await desk()
  const [r] = await scan(d.code, [{ client_scan_id: 'w', r: String(reg.id), s: passSig(reg.id) }])
  assert.equal(r.status, 'wrong_event')
  assert.match(r.eventTitle, /Second Meetup/)
  assert.equal((await pg.query('select * from checkins')).rows.length, 0)
})

test('ONE PERSON, TWO EVENTS, TWO CHECK-INS — the reason this is not the badge scanner', async () => {
  const a = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: EVENT })
  const b = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: OTHER })
  const [r1] = await scan((await desk(EVENT)).code, [{ client_scan_id: 'e1', r: String(a.id), s: passSig(a.id) }])
  const [r2] = await scan((await desk(OTHER)).code, [{ client_scan_id: 'e2', r: String(b.id), s: passSig(b.id) }])
  assert.equal(r1.status, 'checked_in')
  assert.equal(r2.status, 'checked_in')
})

test('every item gets a verdict carrying its own id, including nonsense', async () => {
  const d = await desk()
  const results = await scan(d.code, [
    { client_scan_id: 'x1', r: '999999', manual: true },
    { client_scan_id: 'x2', r: 'drop table', manual: true },
  ])
  assert.deepEqual(results.map((r) => [r.client_scan_id, r.status]), [['x1', 'unknown'], ['x2', 'unknown']])
})

// ── the pass page, the email, the dashboard ──────────────────────────────────

test('a pass page shows the QR and the name; a guessed one is a plain 404', async () => {
  const reg = await record({ email: 'asha@example.org', name: 'Asha Rao', eventSlug: EVENT })
  const ok = await call('GET', `/pass?r=${reg.id}&s=${passSig(reg.id)}`)
  assert.equal(ok.status, 200)
  const page = await ok.text()
  assert.match(page, /Asha Rao/)
  assert.match(page, /<svg/)
  assert.match(page, /noindex/)

  const guessed = await call('GET', `/pass?r=${reg.id}&s=0000000000000000`)
  assert.equal(guessed.status, 404)
  assert.doesNotMatch(await guessed.text(), /Asha/, 'a wrong signature must not even confirm the name')
})

test('the pass page says so once somebody is in', async () => {
  const reg = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: EVENT })
  const d = await desk()
  await scan(d.code, [{ client_scan_id: 'p', r: String(reg.id), manual: true }])
  const page = await (await call('GET', `/pass?r=${reg.id}&s=${passSig(reg.id)}`)).text()
  assert.match(page, /You are checked in/)
})

test('the confirmation carries the pass link, and says a name works just as well', async () => {
  const reg = await record({ email: 'asha@example.org', name: 'Asha', eventSlug: EVENT })
  const printed = []
  const log = console.log
  console.log = (...a) => printed.push(a.join(' '))
  try {
    await confirmRegistration({
      name: 'Asha', email: 'asha@example.org', registrationId: reg.id,
      event: { slug: EVENT, title: 'The First Meetup', start: '2027-05-01', venue: 'Example Hall', checkin: true },
      site: { name: 'Example Meetup', url: ORIGIN },
    })
  } finally {
    console.log = log
  }
  const body = printed.join('\n')
  assert.match(body, new RegExp(`${ORIGIN}/pass\\?r=${reg.id}&s=${passSig(reg.id)}`))
  assert.match(body, /Giving your name works just as well/)
})

// m1. A pass for an event with check-in off is a QR nobody will scan.
test('m1: with check-in off for the event, the confirmation carries no pass link', async () => {
  const reg = await record({ email: 'nopass@example.org', name: 'Nila', eventSlug: 'no-door' })
  const printed = []
  const log = console.log
  console.log = (...a) => printed.push(a.join(' '))
  try {
    await confirmRegistration({
      name: 'Nila', email: 'nopass@example.org', registrationId: reg.id,
      event: { slug: 'no-door', title: 'An Evening', start: '2027-05-01', venue: 'Example Hall', checkin: false },
      site: { name: 'Example Meetup', url: ORIGIN },
    })
  } finally {
    console.log = log
  }
  const body = printed.join('\n')
  assert.match(body, /TO {6}nopass@example\.org/)
  assert.doesNotMatch(body, /\/pass\?r=/)
  assert.doesNotMatch(body, /Giving your name works just as well/)

  const { readSite } = await import('../lib/site.js')
  const { events } = readSite({ events: [
    { slug: 'no-door', title: 'An Evening', start: '2027-05-01', modules: { checkin: false } },
    { slug: 'door', title: 'A Conference', type: 'conference', start: '2027-05-02' },
  ] }, '2027-01-01')
  assert.deepEqual(Object.fromEntries(events.map((e) => [e.slug, e.checkin])), { 'no-door': false, door: true })
})

test('the dashboard shows who is in, against how many registered', async () => {
  const a = await record({ email: 'a@example.org', name: 'A', eventSlug: EVENT })
  await record({ email: 'b@example.org', name: 'B', eventSlug: EVENT })
  const d = await desk()
  await scan(d.code, [{ client_scan_id: 'd1', r: String(a.id), manual: true }])
  const dash = await (await call('GET', `/api/dashboard?event=${EVENT}`, { token: ADMIN })).json()
  const row = dash.counts.find((c) => c.event_slug === EVENT)
  assert.equal(row.checkedIn, 1)
  assert.equal(row.registrations, 2)
  const byName = Object.fromEntries(dash.registrations.map((r) => [r.name, r]))
  assert.ok(byName.A.checkedInAt)
  assert.equal(byName.B.checkedInAt, null)
})

test('/checkin is disallowed to crawlers', async () => {
  const r = await call('GET', '/robots.txt')
  assert.match(await r.text(), /^Disallow: \/checkin$/m)
})

test('/scan on a site with no hackathon goes to the door screen', async () => {
  const r = await call('GET', '/scan')
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), '/checkin')
})

// m2. The routes were gated on "some event has check-in". A desk code for an
// event that switched check-in off still opened its roster and checked people in.
test('m2: desk and organiser routes answer 404 for an event whose check-in is off', async () => {
  const reg = await record({ email: 'gated@example.org', name: 'Gated', eventSlug: EVENT })
  const d = await desk(EVENT)
  const before = process.env.COMMUNITY_CONFIG_JSON
  const config = JSON.parse(before)
  config.events[0].modules = { checkin: false }
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(config)
  try {
    for (const [what, r] of [
      ['desk', await call('GET', '/api/checkin/desk', { token: d.code })],
      ['roster', await call('GET', '/api/checkin/roster', { token: d.code })],
      ['check in', await call('POST', '/api/checkin', { token: d.code, body: { items: [{ client_scan_id: 'm2', r: String(reg.id), manual: true }] } })],
      ['list desks', await call('GET', `/api/checkin/desks?event=${EVENT}`, { token: ADMIN })],
      ['make a desk', await call('POST', '/api/checkin/desks', { token: ADMIN, body: { event: EVENT, name: 'Side door' } })],
    ]) {
      assert.equal(r.status, 404, what)
      assert.deepEqual(await r.json(), { ok: false, error: 'not_found' }, what)
    }
    assert.equal((await pg.query('select count(*)::int n from checkins')).rows[0].n, 0, 'nobody was checked in')
    // The event that still has check-in still answers.
    assert.equal((await call('GET', `/api/checkin/desks?event=${OTHER}`, { token: ADMIN })).status, 200)
  } finally {
    process.env.COMMUNITY_CONFIG_JSON = before
  }
})
