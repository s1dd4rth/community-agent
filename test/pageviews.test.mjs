// Counting reads without costing anybody the page.
//
// The assertions that matter here are the defensive ones. A counter is worth
// having only if it can never be the reason a page is slow or missing, so most
// of this file is about what happens when the database is unavailable, and
// about not counting things that are not reads.
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests, _resetForTests as _resetDb } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { countView, countable, viewsByDay, topPages, localDay, _resetWarningForTests } from '../lib/pageviews.js'

let pg
const real = async (strings, ...vals) => {
  const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
  if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
  return (await pg.query(text, vals)).rows
}

before(async () => {
  pg = new PGlite()
  _setDbForTests(real)
  await ensureSchema()
})

beforeEach(async () => {
  _setDbForTests(real)
  _resetWarningForTests()
  await pg.query('delete from page_views')
})

const rows = async (q) => (await pg.query(q)).rows

// ── what counts as a read ────────────────────────────────────────────────────

test('reading pages count; assets, the API and operational screens do not', () => {
  for (const p of ['/', '/events', '/events/the-agent-jam']) {
    assert.ok(countable(p), `${p} should count`)
  }
  // Not documents, or not public. Counting them would put noise in the one
  // series this table exists to keep clean.
  for (const p of ['/assets/fonts/geist-latin.woff2', '/api/dashboard', '/dashboard',
    '/robots.txt', '/sitemap.xml', '/scan', '/ops', '/favicon.ico']) {
    assert.ok(!countable(p), `${p} should NOT count`)
  }
})

// ── the rollup ───────────────────────────────────────────────────────────────

test('the same page on the same day increments one row rather than adding one', async () => {
  // The whole point of a rollup. Four years of this must be a few thousand rows,
  // not one per read.
  for (let i = 0; i < 5; i++) await countView('/events/the-agent-jam', '2026-08-30')
  const r = await rows("select day, path, views from page_views")
  assert.equal(r.length, 1, 'five reads, one row')
  assert.equal(Number(r[0].views), 5)
})

test('different days are different rows, so the series has a shape', async () => {
  await countView('/', '2026-08-29')
  await countView('/', '2026-08-30')
  await countView('/', '2026-08-30')
  const r = await rows('select day, views from page_views order by day')
  assert.equal(r.length, 2)
  assert.deepEqual(r.map((x) => Number(x.views)), [1, 2])
})

test('nothing stored identifies a person', async () => {
  await countView('/events/the-agent-jam', '2026-08-30')
  const cols = await rows(`select column_name from information_schema.columns
                           where table_name = 'page_views' order by column_name`)
  // A date, a path and a count. Deliberately too little to be personal data,
  // which is what makes it keepable indefinitely.
  assert.deepEqual(cols.map((c) => c.column_name).sort(), ['day', 'path', 'views'])
})

// ── and it can never cost somebody the page ──────────────────────────────────

test('A DATABASE FAILURE LOSES THE COUNT, NEVER THE PAGE', async () => {
  // The assertion the whole module exists to satisfy. countView must resolve,
  // not reject, whatever the database does.
  _setDbForTests(() => { throw new Error('connection refused') })
  const counted = await countView('/', '2026-08-30')
  assert.equal(counted, false, 'it reports honestly that it did not count')
})

test('a database that hangs does not hang the page', async () => {
  // Resolves within its own budget rather than waiting on a query that may
  // never come back.
  _setDbForTests(() => new Promise(() => {}))
  const started = Date.now()
  const counted = await countView('/', '2026-08-30')
  assert.equal(counted, false)
  assert.ok(Date.now() - started < 2000, 'gave up inside its own timeout')
})

test('a broken database is complained about once, not once per request', async () => {
  const said = []
  const err = console.error
  console.error = (...a) => said.push(a.join(' '))
  try {
    _setDbForTests(() => { throw new Error('connection refused') })
    for (let i = 0; i < 5; i++) await countView('/', '2026-08-30')
  } finally { console.error = err }
  assert.equal(said.length, 1, 'five failures, one line — a problem should not become two')
})

// ── reading it back ──────────────────────────────────────────────────────────

test('views come back by day and by page', async () => {
  await countView('/', '2026-08-30')
  await countView('/', '2026-08-30')
  await countView('/events/the-agent-jam', '2026-08-30')

  const byDay = await viewsByDay({ days: 3650 })
  assert.equal(byDay.length, 1)
  assert.equal(byDay[0].views, 3)

  const top = await topPages({ days: 3650 })
  assert.equal(top[0].path, '/')
  assert.equal(top[0].views, 2)
})

test('the day is the community\'s day, not UTC', () => {
  // 01:00 on the 30th in Coimbatore is still the 29th in UTC. Bucketing on UTC
  // filed that read under the previous day and told somebody who knew exactly
  // when they had read it that they were wrong.
  const lateNightIST = new Date('2026-08-29T19:30:00Z')   // 01:00 IST, Aug 30
  assert.equal(localDay('+05:30', lateNightIST), '2026-08-30')
  assert.equal(localDay(null, lateNightIST), '2026-08-29', 'no offset falls back to UTC')

  // And the other direction, so the sign is not assumed.
  const morningUTC = new Date('2026-08-30T02:00:00Z')     // 21:00 Aug 29 in -05:00
  assert.equal(localDay('-05:00', morningUTC), '2026-08-29')
  assert.equal(localDay('+05:30', morningUTC), '2026-08-30')
})

test('a malformed offset counts rather than throwing', () => {
  // A bucket an hour out beats no counting at all.
  const t = new Date('2026-08-30T12:00:00Z')
  for (const bad of ['Asia/Kolkata', '+5:30', '', undefined, '05:30']) {
    assert.equal(localDay(bad, t), '2026-08-30')
  }
})

test('A HEAD REQUEST IS NOT A READ', async () => {
  // HEAD used to 404 site-wide, so this could not arise. Now that it mirrors
  // GET, an uptime monitor polling the front page every minute would otherwise
  // add fourteen hundred imaginary reads a day — corrupting the counter in the
  // most flattering possible direction, which is the worst one.
  process.env.HACKATHON_CONFIG = 'hackathon.config.example.js'
  process.env.MAIL_PROVIDER = 'console'
  const { handle } = await import('../lib/http/app.js')
  const O = 'http://x'

  for (let i = 0; i < 5; i++) await handle(new Request(O + '/', { method: 'HEAD' }))
  const [none] = await rows('select coalesce(sum(views),0)::int n from page_views')
  assert.equal(Number(none.n), 0, 'five pings, no reads')

  await handle(new Request(O + '/'))
  const [one] = await rows('select coalesce(sum(views),0)::int n from page_views')
  assert.equal(Number(one.n), 1, 'and a real GET still counts')
})

test('HEAD mirrors GET without a body, and leaks no internal marker', async () => {
  const { handle } = await import('../lib/http/app.js')
  const O = 'http://x'
  for (const p of ['/', '/events', '/robots.txt']) {
    const g = await handle(new Request(O + p))
    const h = await handle(new Request(O + p, { method: 'HEAD' }))
    assert.equal(h.status, g.status, `${p} must answer HEAD as it answers GET`)
    assert.equal((await h.text()).length, 0, `${p} HEAD must have no body`)
    assert.ok(!h.headers.has('x-head-request'), 'the internal marker must not reach a client')
  }
})

after(async () => { _resetDb() })
