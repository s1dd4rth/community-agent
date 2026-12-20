// Talk scans: signed hall codes, stored raw, never refused.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { upsertAgenda } from '../lib/agenda.js'
import { hallCode, readHallCode, recordScans, scansFor, setLive, liveMap, MAX_SCANS_PER_PASS } from '../lib/talks.js'

process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
const EVENT = 'example-conf-27'
const T0 = Date.parse('2027-03-14T04:30:00Z') // 10:00 IST
const MIN = 60_000
const cfg = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [{ slug: EVENT, type: 'conference', title: 'Example Conf', start: '2027-03-14', agenda: { halls: [{ key: 'main', name: 'Main Hall' }], sessions: [{ hall: 'main', start: '10:00', end: '10:45', title: 'Talk' }] } }],
}
const agenda = {
  halls: [{ key: 'main', name: 'Main Hall' }],
  sessions: [
    { key: 'a', hall_key: 'main', starts_at: T0, ends_at: T0 + 45 * MIN, title: 'Talk one' },
    { key: 'b', hall_key: 'main', starts_at: T0 + 60 * MIN, ends_at: T0 + 105 * MIN, title: 'Talk two' },
  ],
}

let pg, reg, n = 0
const id = () => `scan-${String(++n).padStart(6, '0')}`
const inCode = hallCode(EVENT, 'main', 'in')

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
  await pg.exec('delete from talk_scans; delete from session_live; delete from sessions; delete from halls; delete from registrations')
  await upsertAgenda(EVENT, agenda)
  const r = await pg.query(`insert into registrations (email, name, event_slug) values ('a@example.org', 'Asha Test', $1) returning id, event_slug`, [EVENT])
  reg = r.rows[0]
})

test('a hall code round-trips and a tampered one is null', () => {
  assert.match(inCode, /^CA1\.example-conf-27\.main\.in\.[0-9a-f]{10}$/)
  assert.deepEqual(readHallCode(inCode), { eventSlug: EVENT, hallKey: 'main', action: 'in' })
  assert.deepEqual(readHallCode(`https://example.org/day?h=${encodeURIComponent(inCode)}`), { eventSlug: EVENT, hallKey: 'main', action: 'in' })
  assert.equal(readHallCode(inCode.replace('.in.', '.out.')), null)
  assert.equal(readHallCode(inCode.replace('main', 'studio')), null)
  assert.equal(readHallCode(inCode.slice(0, -1) + (inCode.endsWith('0') ? '1' : '0')), null)
  assert.equal(readHallCode('nonsense'), null)
  assert.equal(readHallCode(null), null)
})

test('a code for another event is refused at the store', async () => {
  const other = hallCode('other-conf', 'main', 'in')
  const sid = id()
  const out = await recordScans(reg, [{ id: sid, code: other, at: T0 }], { via: 'pass', now: T0 })
  assert.deepEqual(out, { stored: [sid], results: [{ id: sid, session_key: null, note: 'wrong_event' }] })
  assert.equal((await scansFor(reg.id, EVENT)).length, 0)
})

test('a forged code and an unknown hall are acknowledged, not stored', async () => {
  const [a, b, c] = [id(), id(), id()]
  const out = await recordScans(reg, [
    { id: a, code: inCode.slice(0, -2) + 'zz', at: T0 },
    { id: b, code: hallCode(EVENT, 'ghost', 'in'), at: T0 },
    { id: c, at: T0 }, // neither a code nor a hall
  ], { now: T0 })
  assert.deepEqual(out.results.map((r) => r.note), ['bad_code', 'unknown_hall', 'malformed'])
  assert.deepEqual(out.stored, [a, b, c])
  assert.equal((await scansFor(reg.id, EVENT)).length, 0)
})

test('the same scan id twice stores once', async () => {
  const sid = id()
  const item = { id: sid, code: inCode, at: T0 + MIN }
  const first = await recordScans(reg, [item], { now: T0 + 5 * MIN })
  const again = await recordScans(reg, [item, item], { now: T0 + 6 * MIN })
  assert.deepEqual(first.results, [{ id: sid, session_key: 'a', note: 'ok' }])
  assert.deepEqual(again.results, first.results)
  assert.equal((await scansFor(reg.id, EVENT)).length, 1)
})

test('a scan an hour before the agenda starts is stored, not refused', async () => {
  const sid = id()
  const out = await recordScans(reg, [{ id: sid, code: inCode, at: T0 - 60 * MIN }], { now: T0 - 59 * MIN })
  assert.deepEqual(out.results, [{ id: sid, session_key: 'a', note: 'early' }])
  const rows = await scansFor(reg.id, EVENT)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].scanned_at, T0 - 60 * MIN)
})

test('a future time is clamped', async () => {
  const sid = id()
  const now = Date.now()
  const out = await recordScans(reg, [{ id: sid, code: inCode, at: now + 3 * 3600_000 }], { now })
  assert.equal(out.results[0].note, 'clock')
  const [row] = await scansFor(reg.id, EVENT)
  assert.ok(Math.abs(row.scanned_at - now) < 1000)
  // Inside the slack the phone's time stands.
  const ok = await recordScans(reg, [{ id: id(), code: inCode, at: T0 + MIN }], { now: T0 })
  assert.equal(ok.results[0].note, 'ok')
})

test('the 401st scan for one pass is dropped and acknowledged', async () => {
  const items = Array.from({ length: MAX_SCANS_PER_PASS + 1 }, (_, i) => ({ id: `bulk-${String(i).padStart(6, '0')}`, code: inCode, at: T0 + i }))
  const out = await recordScans(reg, items, { now: T0 + MIN })
  assert.equal(out.stored.length, MAX_SCANS_PER_PASS + 1)
  assert.equal(out.results.at(-1).note, 'limit')
  assert.equal((await scansFor(reg.id, EVENT)).length, MAX_SCANS_PER_PASS)
  // A retry of a stored one is still fine, and a new one still limited.
  const retry = await recordScans(reg, [items[0], { id: id(), code: inCode, at: T0 }], { now: T0 + MIN })
  assert.deepEqual(retry.results.map((r) => r.note), ['ok', 'limit'])
})

test('malformed items are acknowledged and do not block the rest', async () => {
  const good = id()
  const out = await recordScans(reg, [
    { id: 'short', code: inCode, at: T0 }, null,
    { id: id(), code: inCode, at: 'not a time' },
    { id: good, code: inCode, at: new Date(T0 + MIN).toISOString() },
  ], { now: T0 + 2 * MIN })
  assert.deepEqual(out.results.map((r) => r.note), ['malformed', 'malformed', 'ok'])
  assert.equal(out.stored.length, 3)
  assert.equal((await scansFor(reg.id, EVENT)).length, 1)
})

test('setLive stamps start and end, and an unstarted end borrows the scheduled start', async () => {
  const s = await setLive(EVENT, 'a', { start: true }, 'hall-1', { now: T0 + 5 * MIN })
  assert.equal(s.started_at, T0 + 5 * MIN)
  assert.equal(s.ended_at, null)
  const e = await setLive(EVENT, 'a', { end: true }, 'hall-1', { now: T0 + 50 * MIN })
  assert.deepEqual([e.started_at, e.ended_at], [T0 + 5 * MIN, T0 + 50 * MIN])
  const never = await setLive(EVENT, 'b', { end: true }, 'hall-1', { now: T0 + 110 * MIN })
  assert.deepEqual([never.started_at, never.ended_at], [T0 + 60 * MIN, T0 + 110 * MIN])
  assert.deepEqual(await liveMap(EVENT), { a: { started_at: T0 + 5 * MIN, ended_at: T0 + 50 * MIN }, b: { started_at: T0 + 60 * MIN, ended_at: T0 + 110 * MIN } })
  await assert.rejects(() => setLive(EVENT, 'zzz', { start: true }, 'x'), /no session/)
})

test('an unsigned item from a pass is acknowledged and not stored', async () => {
  const sid = id()
  const out = await recordScans(reg, [{ id: sid, hall_key: 'main', action: 'in', at: T0 + MIN }], { via: 'pass', now: T0 + 2 * MIN })
  assert.deepEqual(out, { stored: [sid], results: [{ id: sid, session_key: null, note: 'unsigned' }] })
  assert.equal((await scansFor(reg.id, EVENT)).length, 0)
  // via on an item is ignored; only the caller's option counts.
  const sneaky = await recordScans(reg, [{ id: id(), via: 'crew', trustedHall: 'main', hall_key: 'main', action: 'in', at: T0 }], { now: T0 + MIN })
  assert.equal(sneaky.results[0].note, 'unsigned')
})

test('a crew call with trustedHall stores in that hall whatever the item names', async () => {
  await upsertAgenda(EVENT, { halls: [{ key: 'studio', name: 'Studio' }], sessions: [{ key: 's1', hall_key: 'studio', starts_at: T0, ends_at: T0 + 45 * MIN, title: 'Studio talk' }] }, { source: 'csv' })
  const sid = id()
  const out = await recordScans(reg, [{ id: sid, hall_key: 'main', action: 'in', at: T0 + MIN }], { via: 'crew', trustedHall: 'studio', now: T0 + 2 * MIN })
  assert.deepEqual(out.results, [{ id: sid, session_key: 's1', note: 'ok' }])
  const [row] = await scansFor(reg.id, EVENT)
  assert.deepEqual([row.hall_key, row.via], ['studio', 'crew'])
})

test('a bad time is acknowledged and does not fail the batch', async () => {
  const good = id()
  const items = [8.64e15, -1, 'x', Date.UTC(1999, 11, 31)].map((at) => ({ id: id(), code: inCode, at }))
  const out = await recordScans(reg, [...items, { id: good, code: inCode, at: T0 + MIN }], { now: T0 + 2 * MIN })
  assert.deepEqual(out.results.map((r) => r.note), ['malformed', 'malformed', 'malformed', 'malformed', 'ok'])
  assert.equal(out.stored.length, 5)
  assert.equal((await scansFor(reg.id, EVENT)).length, 1)
})

test('a scan id already stored for another pass says nothing about that row', async () => {
  const other = (await pg.query(`insert into registrations (email, name, event_slug) values ('b@example.org', 'Bo Test', $1) returning id, event_slug`, [EVENT])).rows[0]
  const sid = id()
  await recordScans(other, [{ id: sid, code: inCode, at: T0 + MIN }], { now: T0 + 2 * MIN })
  const out = await recordScans(reg, [{ id: sid, code: inCode, at: T0 + MIN }], { now: T0 + 2 * MIN })
  assert.deepEqual(out.results, [{ id: sid, session_key: null, note: 'id_taken' }])
  assert.equal((await scansFor(reg.id, EVENT)).length, 0)
  assert.equal((await scansFor(other.id, EVENT)).length, 1)
})

test('a hall with no sessions says no_session, not early', async () => {
  await upsertAgenda(EVENT, { halls: [{ key: 'empty', name: 'Empty' }], sessions: [] }, { source: 'csv' })
  const sid = id()
  const out = await recordScans(reg, [{ id: sid, code: hallCode(EVENT, 'empty', 'in'), at: T0 }], { now: T0 + MIN })
  assert.deepEqual(out.results, [{ id: sid, session_key: null, note: 'no_session' }])
  assert.equal((await scansFor(reg.id, EVENT)).length, 1)
})
