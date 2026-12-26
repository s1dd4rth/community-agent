// A deployment with no hackathon has no `participants` table, and one with
// check-in off has no `checkins` table. The feedback summary and the report
// must still answer: they read those tables only when they exist.
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'

const { _setDbForTests } = await import('../lib/db.js')
const { ensureForConfig } = await import('../lib/schema.js')
const { _resetForTests } = await import('../lib/config.js')
const { summary } = await import('../lib/feedback.js')
const { buildReport } = await import('../lib/report.js')

const base = { timezone: 'Asia/Kolkata', site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console', replyTo: 'hello@example.org' } }
const saved = process.env.COMMUNITY_CONFIG_JSON
afterEach(() => { if (saved === undefined) delete process.env.COMMUNITY_CONFIG_JSON; else process.env.COMMUNITY_CONFIG_JSON = saved; _resetForTests() })

async function fresh(event) {
  const config = { ...base, events: [event] }
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(config)
  _resetForTests()
  const pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(config)
  return pg
}
const exists = async (pg, t) => (await pg.query('select to_regclass($1)::text as t', [t])).rows[0].t !== null

async function answer(pg, slug, email, door) {
  const id = (await pg.query("insert into registrations (email, name, event_slug) values ($1, 'Asha Rao', $2) returning id", [email, slug])).rows[0].id
  if (door) await pg.query("insert into checkins (registration_id, event_slug, desk) values ($1, $2, 'Front door')", [id, slug])
  await pg.query("insert into feedback (event_slug, subject_key, role, ratings, answers) values ($1, $2, 'participant', '{\"overall\":5}', '{}')", [slug, `reg:${id}`])
}

test('meetup only: summary and report work with no participants table', async () => {
  const pg = await fresh({ slug: 'evening', type: 'meetup', title: 'An Evening', start: '2027-04-01' })
  assert.equal(await exists(pg, 'participants'), false)
  await answer(pg, 'evening', 'asha@example.org', true)
  const s = await summary({ eventSlug: 'evening' })
  assert.equal(s.responses, 1)
  assert.equal(s.checkedIn, 1)
  assert.equal(s.doorResponses, 1)
  const report = await buildReport('evening')
  assert.ok(report.sections.find((x) => x.id === 'feedback'))
})

test('conference only: summary and report work with no participants table', async () => {
  const pg = await fresh({ slug: 'summit', type: 'conference', title: 'A Summit', start: '2027-03-06' })
  assert.equal(await exists(pg, 'participants'), false)
  await answer(pg, 'summit', 'asha@example.org', true)
  const s = await summary({ eventSlug: 'summit' })
  assert.equal(s.responses, 1)
  assert.equal(s.doorResponses, 1)
  await buildReport('summit')
})

test('check-in off: no checkins table, checkedIn stays null', async () => {
  const pg = await fresh({ slug: 'nodoor', type: 'meetup', title: 'No Door', start: '2027-07-01', modules: { checkin: false, registration: true } })
  assert.equal(await exists(pg, 'checkins'), false)
  assert.equal(await exists(pg, 'participants'), false)
  const id = (await pg.query("insert into registrations (email, name, event_slug) values ('a@example.org', 'Asha Rao', 'nodoor') returning id")).rows[0].id
  await pg.query("insert into feedback (event_slug, subject_key, role, ratings, answers) values ('nodoor', $1, 'participant', '{}', '{}')", [`reg:${id}`])
  const s = await summary({ eventSlug: 'nodoor' })
  assert.equal(s.responses, 1)
  assert.equal(s.checkedIn, null)
  assert.equal(s.doorResponses, null)
  await buildReport('nodoor')
})
