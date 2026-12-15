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
      { slug: 'closed-evening', title: 'Closed', start: '2027-05-01', modules: { registration: false, checkin: false } },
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
