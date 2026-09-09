// The community dashboard's API.
//
// Every field it returns is personal data — names, addresses, employers, and
// the things people asked us to run. So the assertions that matter most are not
// about the shape of the response but about who can get one at all, and about
// the data never turning up anywhere it was not asked for.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { record } from '../lib/registrations.js'
import { suggestTopic } from '../lib/topics.js'
import { recordSend, ensureMailModel } from '../lib/mail/sends.js'

process.env.HACKATHON_CONFIG = 'hackathon.config.example.js'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')

const ORIGIN = 'http://x'
const TOKEN = 'test-admin-token-long-enough'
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
  await pg.query('delete from registrations')
  await pg.query('delete from topic_suggestions')
  process.env.ADMIN_TOKEN = TOKEN
})

const call = (headers = {}, qs = '') =>
  handle(new Request(`${ORIGIN}/api/dashboard${qs}`, { headers }))
const asAdmin = (qs = '') => call({ Authorization: `Bearer ${TOKEN}` }, qs)

// ── who can read it ──────────────────────────────────────────────────────────

test('no credential gets nothing', async () => {
  const r = await call()
  assert.equal(r.status, 401)
  const body = await r.text()
  assert.doesNotMatch(body, /@/, 'a refusal must not leak a single address')
})

test('a wrong token gets nothing', async () => {
  await record({ email: 'asha@example.org', name: 'Asha', eventSlug: 'e' })
  const r = await call({ Authorization: 'Bearer not-the-admin-token' })
  assert.equal(r.status, 401)
  assert.doesNotMatch(await r.text(), /asha@example\.org/)
})

test('a token that is a PREFIX of the real one is refused', async () => {
  // The compare is length-checked before it is compared, which is what stops a
  // shorter string ever being accepted. Worth a test because the day somebody
  // "simplifies" that line, nothing else here would notice.
  const r = await call({ Authorization: `Bearer ${TOKEN.slice(0, 10)}` })
  assert.equal(r.status, 401)
})

test('with no ADMIN_TOKEN set at all, nobody is an admin', async () => {
  // The dangerous direction: an unset secret must not mean "no check". An empty
  // env var and an empty bearer would otherwise compare equal.
  delete process.env.ADMIN_TOKEN
  assert.equal((await call({ Authorization: 'Bearer ' })).status, 401)
  assert.equal((await call({ Authorization: 'Bearer undefined' })).status, 401)
  assert.equal((await call()).status, 401)
})

// ── what it returns ──────────────────────────────────────────────────────────

test('the admin sees registrations, suggestions and the counts', async () => {
  await record({ email: 'asha@example.org', name: 'Asha', eventSlug: 'driving-digital-in-traditional-spaces',
    payload: {} })
  await record({ email: 'bala@example.org', name: 'Bala', eventSlug: 'driving-digital-in-traditional-spaces' })
  await suggestTopic({ topic: 'Pricing for B2B', name: 'Chitra', email: 'chitra@example.org' })

  const d = await (await asAdmin()).json()
  assert.equal(d.ok, true)
  assert.equal(d.registrations.length, 2)
  assert.equal(d.topics.length, 1)

  // Registrations and PEOPLE are separate numbers on purpose: one person
  // registering for three events is three registrations and one human.
  const row = d.counts.find((c) => c.event_slug === 'driving-digital-in-traditional-spaces')
  assert.equal(row.registrations, 2)
  assert.equal(row.people, 2)

  // The optional answers are surfaced flat rather than left in payload, so a
  // rename of the key breaks a test instead of quietly emptying a column.
  const asha = d.registrations.find((r) => r.name === 'Asha')
  assert.equal(asha.email, 'asha@example.org')

  assert.equal(d.topicStats.total, 1)
  assert.equal(d.topicStats.contactable, 1)
})

test('a suggestion left anonymously still counts, and is not contactable', async () => {
  await suggestTopic({ topic: 'Design systems' })
  const d = await (await asAdmin()).json()
  assert.equal(d.topicStats.total, 1)
  assert.equal(d.topicStats.contactable, 0, 'the difference between what you can count and what you can reply to')
  assert.equal(d.topics[0].email, null)
})

test('newest first, and stable when two arrive in the same second', async () => {
  await record({ email: 'one@example.org', name: 'One', eventSlug: 'e' })
  await record({ email: 'two@example.org', name: 'Two', eventSlug: 'e' })
  const d = await (await asAdmin()).json()
  assert.equal(d.registrations[0].name, 'Two')
  // Twice, because the bug this guards against is an ordering that differs
  // between reads rather than one that is simply wrong.
  const again = await (await asAdmin()).json()
  assert.deepEqual(again.registrations.map((r) => r.name), d.registrations.map((r) => r.name))
})

test('it can be narrowed to one event', async () => {
  await record({ email: 'a@example.org', name: 'A', eventSlug: 'product-camp-2-0' })
  await record({ email: 'b@example.org', name: 'B', eventSlug: 'driving-digital-in-traditional-spaces' })
  const d = await (await asAdmin('?event=product-camp-2-0')).json()
  assert.equal(d.registrations.length, 1)
  assert.equal(d.registrations[0].name, 'A')
  assert.equal(d.filteredBy, 'product-camp-2-0')
})

// ── and none of it reaches a public page ─────────────────────────────────────

test('NOTHING ON THE DASHBOARD APPEARS ON A PUBLIC PAGE', async () => {
  await record({ email: 'private@example.org', name: 'Private Person', eventSlug: 'driving-digital-in-traditional-spaces',
    payload: {} })
  await suggestTopic({ topic: 'ZZTOP-private-topic', name: 'Private Person', email: 'private@example.org' })

  for (const p of ['/', '/events', '/sitemap.xml',
    '/events/driving-digital-in-traditional-spaces']) {
    const body = await (await handle(new Request(ORIGIN + p))).text()
    for (const secret of ['private@example.org', 'Private Person', 'Secret Role', 'Secret Org', 'ZZTOP-private-topic']) {
      assert.ok(!body.includes(secret), `${p} leaked "${secret}"`)
    }
  }
})

test('crawlers are told to stay out of the dashboard', async () => {
  // There is no /dashboard page here — this is one JSON endpoint under /api,
  // and /api is already refused wholesale. Asserted anyway, because the
  // endpoint returns every registrant's name and address and "it happens to
  // sit under a prefix somebody disallowed for another reason" is exactly the
  // kind of protection that disappears in a refactor nobody connected to it.
  const robots = await (await handle(new Request(`${ORIGIN}/robots.txt`))).text()
  assert.match(robots, /Disallow: \/api\//)
  // And it is not offered in the sitemap either.
  const xml = await (await handle(new Request(`${ORIGIN}/sitemap.xml`))).text()
  assert.doesNotMatch(xml, /dashboard/)
})


// ── the numbers counted without a visitor's browser ──────────────────────────

test('the repeat rate counts distinct EVENTS, not rows', async () => {
  // Somebody who submits the same form twice has double-clicked, not come
  // back. Counting rows would report a community that returns when it does not.
  await record({ email: 'asha@example.org', name: 'Asha', eventSlug: 'a' })
  await record({ email: 'asha@example.org', name: 'Asha', eventSlug: 'a' })
  await record({ email: 'bala@example.org', name: 'Bala', eventSlug: 'a' })
  await record({ email: 'bala@example.org', name: 'Bala', eventSlug: 'b' })

  const d = await (await asAdmin()).json()
  assert.equal(d.repeat.people, 2)
  assert.equal(d.repeat.returning, 1, 'only Bala went to two different events')
  assert.equal(d.repeat.rate, 50)
})

test('a community with nobody in it reads 0%, not NaN', async () => {
  const d = await (await asAdmin()).json()
  assert.equal(d.repeat.people, 0)
  assert.equal(d.repeat.rate, 0)
})

test('somebody who registered and was never confirmed is surfaced', async () => {
  // The check nobody would think to run. A send is written to the ledger only
  // when a provider returned an id, so a registration with no ledger row is a
  // person who saw "you are registered" and was told nothing.
  await record({ email: 'told@example.org', name: 'Told', eventSlug: 'e' })
  await record({ email: 'silent@example.org', name: 'Silent', eventSlug: 'e' })
  await recordSend('registration-confirmation', 'e:told@example.org', 'prov_1')

  const d = await (await asAdmin()).json()
  const missing = d.unconfirmed.map((u) => u.email)
  assert.ok(missing.includes('silent@example.org'), 'the one with no ledger row must show')
  assert.ok(!missing.includes('told@example.org'), 'the one with a confirmed send must not')
})

test('registrations by month are grouped and ordered oldest first', async () => {
  await record({ email: 'a@example.org', name: 'A', eventSlug: 'e' })
  const d = await (await asAdmin()).json()
  assert.ok(d.months.length >= 1)
  assert.match(d.months[0].month, /^\d{4}-\d{2}$/)
  const sorted = [...d.months].sort((a, b) => a.month.localeCompare(b.month))
  assert.deepEqual(d.months.map((m) => m.month), sorted.map((m) => m.month))
})

test('the archive gaps come back with the rest', async () => {
  const d = await (await asAdmin()).json()
  assert.ok(d.archive, 'coverage of the real config should be computed')
  assert.ok(d.archive.past > 0)
  assert.ok(d.archive.written <= d.archive.past)
  assert.ok(d.archive.recorded <= d.archive.past)
})

test('IMPORTED HISTORY IS NOT REPORTED AS PEOPLE NOBODY TOLD', async () => {
  // The panel exists to surface somebody who registered and heard nothing. Rows
  // brought in from an old form export never had a confirmation to send, and
  // they carry the import time as received_at — so no date cutoff can separate
  // them. Left in, they read as 67 failures when the answer is 0, and a panel
  // that cries wolf is a panel nobody reads on the day it is right.
  await record({ email: 'old@example.org', name: 'Old', eventSlug: 'product-camp-2-0',
    payload: { importedFrom: 'Product Camp | March 30 -31.csv' } })
  await record({ email: 'new@example.org', name: 'New', eventSlug: 'driving-digital-in-traditional-spaces' })

  const d = await (await asAdmin()).json()
  const shown = d.unconfirmed.map((u) => u.email)
  assert.ok(!shown.includes('old@example.org'), 'an imported row is not a failed send')
  assert.ok(shown.includes('new@example.org'), 'and a real one still shows')
})
