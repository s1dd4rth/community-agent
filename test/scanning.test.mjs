// The scanning rules. Every one of these is a bug that reached a real person.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'


process.env.BADGE_SECRET = 'test-secret-at-least-16-chars-long'
// The EXAMPLE config, never the operator's own: community.config.js is
// gitignored, so a suite that reads it goes red on a fresh clone — which
// teaches a new contributor that red is normal. ||= so a developer or CI
// can still point this somewhere else.
process.env.COMMUNITY_CONFIG ||= 'community.config.example.js'

const { eligible, recordScans } = await import('../lib/scanning.js')
const { sign, verify } = await import('../lib/badges.js')

test('a badge signature verifies, and a forged one does not', () => {
  assert.equal(verify('T4G-0001', sign('T4G-0001')), true)
  assert.equal(verify('T4G-0002', sign('T4G-0001')), false)
  assert.equal(verify('T4G-0001', 'deadbeef'), false)
  // Wrong length must be false, not a thrown timingSafeEqual — that would turn
  // a bad badge into a 500 at the desk.
  assert.equal(verify('T4G-0001', 'ab'), false)
})

test('signing refuses when the secret is missing or too short', async () => {
  const keep = process.env.BADGE_SECRET
  process.env.BADGE_SECRET = 'short'
  const fresh = await import('../lib/badges.js?nocache=1')
  assert.throws(() => fresh.sign('T4G-0001'), /at least 16 characters/)
  process.env.BADGE_SECRET = keep
})

test('eligibility comes from config, not code', () => {
  const kind = { id: 'dinner', eligibility: { source: 'team', path: 'overnight', equals: true } }
  assert.equal(eligible(kind, { team_attributes: { overnight: true } }), true)
  assert.equal(eligible(kind, { team_attributes: { overnight: false } }), false)
  assert.equal(eligible(kind, { team_attributes: {} }), false)
  // No rule means everybody.
  assert.equal(eligible({ id: 'lunch' }, { team_attributes: {} }), true)
})

// A tiny fake that answers the queries recordScans makes, in order.
function db(person, { hasPrereq = false, inserted = true } = {}) {
  return (strings) => {
    const q = strings.join('?').replace(/\s+/g, ' ')
    if (q.includes('from participants p left join teams t')) return Promise.resolve(person ? [person] : [])
    if (q.includes('select 1 from scans')) return Promise.resolve(hasPrereq ? [{}] : [])
    if (q.includes('insert into scans')) return Promise.resolve(inserted ? [{ id: 1, scanned_at: 'T' }] : [])
    if (q.includes('insert into scan_rejects')) return Promise.resolve([])
    return Promise.resolve([])
  }
}
const ACTIVE = { code: 'T4G-0001', name: 'A', status: 'active', attributes: {}, team_attributes: {}, team_archived: false }
const station = { name: 'desk', allowed_kinds: [] }
const scan = (kind, extra = {}) => ({ code: 'T4G-0001', kind, manual: true, ...extra })
const EV = { eventSlug: 'build-for-good-27' }

test('a meal is refused when the person has not checked in', async () => {
  _setDbForTests(db(ACTIVE, { hasPrereq: false }))
  const [r] = await recordScans(station, [scan('lunch_d1')], EV)
  assert.equal(r.status, 'missing_prerequisite')
  _resetForTests()
})

test('check-in is processed before a meal in the SAME batch', async () => {
  // The offline case: a desk out of signal until lunch uploads its 9 AM
  // check-ins alongside the 1 PM meals, meal first in the array.
  const seen = new Set()
  _setDbForTests((strings, ...v) => {
    const q = strings.join('?').replace(/\s+/g, ' ')
    if (q.includes('from participants p left join teams t')) return Promise.resolve([ACTIVE])
    // v[0] is the event; v[2] the kind, in both the prerequisite read and the insert.
    if (q.includes('select 1 from scans')) return Promise.resolve(seen.has(v[2]) ? [{}] : [])
    if (q.includes('insert into scans')) { seen.add(v[2]); return Promise.resolve([{ id: 1, scanned_at: 'T' }]) }
    return Promise.resolve([])
  })
  const out = await recordScans(station, [scan('lunch_d1'), scan('checkin')], EV)
  assert.equal(out[1].status, 'recorded', 'check-in recorded')
  assert.equal(out[0].status, 'recorded', 'lunch recorded because check-in went first')
  // And results come back in INPUT order, or the scanner strands its queue.
  assert.equal(out[0].kind, 'lunch_d1')
  assert.equal(out[1].kind, 'checkin')
  _resetForTests()
})

test('a withdrawn badge is refused', async () => {
  _setDbForTests(db({ ...ACTIVE, status: 'withdrawn' }))
  const [r] = await recordScans(station, [scan('checkin')], EV)
  assert.equal(r.status, 'withdrawn')
  _resetForTests()
})

test('a member of an archived team is refused', async () => {
  _setDbForTests(db({ ...ACTIVE, team_archived: true }))
  const [r] = await recordScans(station, [scan('checkin')], EV)
  assert.equal(r.status, 'withdrawn')
  _resetForTests()
})

test('a station only records the kinds it is scoped to', async () => {
  _setDbForTests(db(ACTIVE))
  const [r] = await recordScans({ name: 'lunch desk', allowed_kinds: ['lunch_d1'] }, [scan('goodies')], EV)
  assert.equal(r.status, 'not_allowed')
  _resetForTests()
})

test('every refusal tells the volunteer what to do, and none says turn them away', async () => {
  const { GUIDANCE } = await import('../lib/scanning.js')
  for (const [k, text] of Object.entries(GUIDANCE)) {
    assert.ok(text.length > 20, `${k} needs real guidance`)
    assert.doesNotMatch(text, /turn (them )?away(?!.)/i, `${k} must not say turn them away`)
  }
})
