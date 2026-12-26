// Naming an event that has the feature switched off is the same as asking for
// a feature that does not exist: 404, nothing read, nothing written. Without
// this, ?event=<a meetup> on the judging screen dereferenced a rubric the
// meetup never had and answered 500, and a registration was recorded for an
// event that takes none.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests, _resetForTests } from '../lib/db.js'

process.env.COMMUNITY_CONFIG = 'community.config.example.js'
process.env.ADMIN_TOKEN = 'admin-token-for-tests-0000000000'
const { handle } = await import('../lib/http/app.js')

const MEETUP = 'what-testing-is-for'           // the example's meetup: no judging, no scanning
const req = (path, { method = 'GET', token, body } = {}) =>
  new Request('http://x' + path, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
const notFound = async (r, what) => {
  assert.equal(r.status, 404, what)
  assert.deepEqual(await r.json(), { ok: false, error: 'not_found' }, what)
}

test('judging, named for a meetup, is a 404 — not a 500 and not a score', async () => {
  const writes = []
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from judges')) return Promise.resolve([{ id: 1, name: 'J', panel: null, active: true }])
    if (q.includes('insert')) writes.push(q)
    return Promise.resolve([])
  })
  try {
    await notFound(await handle(req(`/api/judge?event=${MEETUP}`, { token: 'judge-code' })), 'GET')
    await notFound(await handle(req('/api/judge', {
      method: 'POST', token: 'judge-code', body: { event: MEETUP, team_code: 'T', values: { impact: 3 } },
    })), 'POST')
    assert.deepEqual(writes, [])
    // The event that does judge still answers.
    assert.equal((await handle(req('/api/judge?event=build-for-good-27', { token: 'judge-code' }))).status, 200)
  } finally { _resetForTests() }
})

test('scanning, ops, print and mentor notes refuse a meetup the same way', async () => {
  const ADMIN = process.env.ADMIN_TOKEN
  _setDbForTests(() => Promise.resolve([]))
  try {
    await notFound(await handle(req(`/api/scan/config?event=${MEETUP}`, { token: ADMIN })), 'scan config')
    await notFound(await handle(req(`/api/scan?event=${MEETUP}`, { method: 'POST', token: ADMIN, body: { scans: [{}] } })), 'scan')
    await notFound(await handle(req(`/api/ops?event=${MEETUP}`, { token: ADMIN })), 'ops')
    await notFound(await handle(req(`/api/print?kind=badges&event=${MEETUP}`, { token: ADMIN })), 'print')
    await notFound(await handle(req('/api/mentor-notes', {
      method: 'POST', token: ADMIN, body: { event: MEETUP, team: 'T', author: 'M', note: 'x' },
    })), 'mentor notes')
  } finally { _resetForTests() }
})

test('a registration for an event that takes none is a 404, and no row is written', async () => {
  const pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  const { ensureSchema } = await import('../lib/schema.js')
  await ensureSchema()
  // Read per request by /api/register, so it can be swapped in for this test.
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({
    site: { name: 'Example Community', url: 'https://example.org' },
    events: [
      { slug: 'closed-evening', title: 'Closed', start: '2027-05-01', modules: { registration: false, checkin: false, feedback: false } },
      { slug: 'open-evening', title: 'Open', start: '2027-06-01' },
    ],
  })
  try {
    const body = { name: 'Asha', email: 'asha@example.org' }
    await notFound(await handle(req('/api/register', { method: 'POST', body: { ...body, event: 'closed-evening' } })), 'closed')
    assert.equal((await pg.query('select count(*)::int as n from registrations')).rows[0].n, 0)

    // Naming none picks the only event taking registrations — the closed one
    // is not a candidate, so this is not ambiguous.
    const r = await handle(req('/api/register', { method: 'POST', body }))
    assert.equal(r.status, 200)
    assert.equal((await r.json()).registration.event_slug, 'open-evening')
  } finally {
    delete process.env.COMMUNITY_CONFIG_JSON
    _resetForTests()
    await pg.close?.()
  }
})

// I2. The event page rendered a free sign-up form for every upcoming event, and
// its POST recorded without asking whether the event takes registrations — so
// a paid conference (registration off, buyers imported) showed a free form.
test('I2: registration off: no form on the event page, and its POST is a 404 that records and mails nothing', async () => {
  const { _resetForTests: resetSite, _resetLimitsForTests } = await import('../lib/http/routes/documents.js')
  const { _setResolverForTests } = await import('../lib/email.js')
  _setResolverForTests({ resolveMx: async () => [{ exchange: 'mx.test', priority: 10 }] })
  const pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  const { ensureSchema } = await import('../lib/schema.js')
  const { ensureMailModel } = await import('../lib/mail/sends.js')
  await ensureSchema()
  await ensureMailModel()
  const saved = { provider: process.env.MAIL_PROVIDER }
  process.env.MAIL_PROVIDER = 'console'
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({
    timezone: 'Asia/Kolkata',
    site: { name: 'Example Community', url: 'https://example.org' },
    mail: { from: 'Example <hello@example.org>', provider: 'console' },
    events: [
      { slug: 'paid-conf', type: 'conference', title: 'Paid Conf', start: '2027-05-01',
        registrationUrl: 'https://tickets.example.org/paid-conf', modules: { registration: false, import: true } },
      { slug: 'closed-evening', title: 'Closed', start: '2027-05-02', modules: { registration: false, checkin: false, feedback: false } },
      { slug: 'open-evening', title: 'Open', start: '2027-06-01' },
    ],
  })
  resetSite()
  _resetLimitsForTests()
  const printed = []
  const realLog = console.log
  console.log = (...a) => printed.push(a.join(' '))
  const post = (slug, ip) => handle(new Request(`http://x/events/${slug}`, {
    method: 'POST',
    body: new URLSearchParams({ name: 'Asha', email: 'asha@example.org' }),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
  }))
  try {
    const paid = await (await handle(new Request('http://x/events/paid-conf'))).text()
    assert.doesNotMatch(paid, /<form class="register"/, 'no free form on a paid event')
    assert.match(paid, /<a href="https:\/\/tickets\.example\.org\/paid-conf">Register for this event<\/a>/)
    const closed = await (await handle(new Request('http://x/events/closed-evening'))).text()
    assert.doesNotMatch(closed, /<form class="register"/)
    const open = await (await handle(new Request('http://x/events/open-evening'))).text()
    assert.match(open, /<form class="register" method="post" action="\/events\/open-evening#register">/)

    for (const slug of ['paid-conf', 'closed-evening']) {
      const r = await post(slug, '9.9.9.1')
      assert.equal(r.status, 404, slug)
    }
    assert.equal((await pg.query('select count(*)::int as n from registrations')).rows[0].n, 0, 'nothing recorded')
    assert.equal((await pg.query('select count(*)::int as n from mail_sends')).rows[0].n, 0)
    assert.equal(printed.filter((l) => /TO {6}asha@/.test(l)).length, 0, 'nothing mailed')

    const ok = await post('open-evening', '9.9.9.2')
    assert.equal(ok.status, 303)
    assert.match(ok.headers.get('location'), /r=ok/)
    assert.equal((await pg.query("select count(*)::int as n from registrations where event_slug = 'open-evening'")).rows[0].n, 1)
  } finally {
    console.log = realLog
    Reflect.deleteProperty(process.env, 'COMMUNITY_CONFIG_JSON')
    if (saved.provider === undefined) Reflect.deleteProperty(process.env, 'MAIL_PROVIDER')
    else process.env.MAIL_PROVIDER = saved.provider
    resetSite()
    _resetForTests()
    await pg.close?.()
  }
})

test('I2: import no longer needs registration; check-in needs registration or import', async () => {
  const { resolveModules } = await import('../lib/features.js')
  const paid = resolveModules('conference', { registration: false, import: true })
  assert.equal(paid.registration, false)
  assert.equal(paid.import, true)
  assert.equal(paid.checkin, true, 'imported buyers can still be checked in at the door')
  assert.throws(() => resolveModules('conference', { registration: false }), /modules\.checkin needs registration or import/)
})
