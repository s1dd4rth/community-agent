// The day's arithmetic: which talk a scan belongs to, when an open check-in
// closes, which talks count, and which halls need a nudge. Pure functions, so
// `now` is always passed in and nothing here touches a database or the clock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  IN_OPENS_BEFORE_MIN, OUT_CLOSES_AFTER_MIN, OVERRUN_MAX_MIN, NUDGE_AFTER_MIN,
  bounds, sessionAt, attendance, talksAttended, overrunning, hallsToCheck,
} from '../lib/day.js'

const MIN = 60_000
const t = (hhmm) => Date.parse(`2027-05-01T${hhmm}:00Z`)
const s = (key, hall_key, from, to, extra = {}) =>
  ({ key, hall_key, starts_at: t(from), ends_at: t(to), countable: true, kind: 'talk', ...extra })

const halls = [{ key: 'main', name: 'Main hall' }, { key: 'lab', name: 'Lab' }]
const warmup = s('warm', 'main', '09:00', '09:30', { countable: false, kind: 'warmup' })
const A = s('a', 'main', '10:00', '11:00')
const lunch = s('lunch', 'main', '11:00', '12:30', { countable: false, kind: 'break' })
const B = s('b', 'main', '14:00', '15:00')
const C = s('c', 'lab', '10:00', '11:00')
const sessions = [warmup, A, lunch, B, C]

test('bounds: scheduled when nothing is live, capped at the overrun maximum', () => {
  assert.deepEqual(bounds(A), { start: A.starts_at, end: A.ends_at })
  assert.equal(bounds(A, { started_at: A.starts_at + 3 * MIN }).start, A.starts_at + 3 * MIN)
  assert.equal(bounds(A, { started_at: A.starts_at }).end, A.ends_at + OVERRUN_MAX_MIN * MIN)
  assert.equal(bounds(A, { started_at: A.starts_at, ended_at: A.ends_at + 10 * MIN }).end, A.ends_at + 10 * MIN)
  assert.equal(bounds(A, { started_at: A.starts_at, ended_at: A.ends_at + 500 * MIN }).end, A.ends_at + OVERRUN_MAX_MIN * MIN)
  assert.equal(bounds(A, { ended_at: A.ends_at - 5 * MIN }).end, A.ends_at - 5 * MIN)
})

test('a scan 10 minutes before a talk is early and belongs to it', () => {
  const r = sessionAt(sessions, {}, 'main', B.starts_at - 10 * MIN)
  assert.equal(r.session.key, 'b')
  assert.equal(r.note, 'early')
  assert.equal(sessionAt(sessions, {}, 'main', B.starts_at - IN_OPENS_BEFORE_MIN * MIN).note, 'early')
})

test('a scan inside a talk is ok', () => {
  const r = sessionAt(sessions, {}, 'main', A.starts_at + 20 * MIN)
  assert.deepEqual([r.session.key, r.note], ['a', 'ok'])
})

test('a scan in the gap between two talks is between and goes to the nearer', () => {
  // A ended 11:00, B starts 14:00; breaks are never matched.
  const soon = sessionAt(sessions, {}, 'main', t('11:00') + (OUT_CLOSES_AFTER_MIN + 20) * MIN)
  assert.deepEqual([soon.session.key, soon.note], ['a', 'between'])
  const later = sessionAt(sessions, {}, 'main', t('13:00'))
  assert.deepEqual([later.session.key, later.note], ['b', 'between'])
})

test('just after a talk ends is late for it', () => {
  const r = sessionAt(sessions, {}, 'main', A.ends_at + 10 * MIN)
  assert.deepEqual([r.session.key, r.note], ['a', 'late'])
})

test('a hall with no sessions has no session', () => {
  assert.deepEqual(sessionAt(sessions, {}, 'empty', t('10:00')), { session: null, note: 'between' })
})

test('an overrun: talk A started on time, never ended, talk B in the other hall', () => {
  const live = { a: { started_at: A.starts_at } }
  const inside = sessionAt(sessions, live, 'main', A.ends_at + 40 * MIN)
  assert.deepEqual([inside.session.key, inside.note], ['a', 'ok'])
  const capped = sessionAt(sessions, live, 'main', A.ends_at + 95 * MIN)
  assert.deepEqual([capped.session.key, capped.note], ['a', 'late'])
})

test('an overrunning talk does not make the next talk\'s check-ins late', () => {
  const A2 = s('a2', 'main', '10:00', '11:00')
  const B2 = s('b2', 'main', '11:15', '12:15')
  const all = [A2, B2]
  // A2 overruns to 11:30 (never ended); B2 has not been started.
  const live = { a2: { started_at: A2.starts_at } }
  const during = sessionAt(all, live, 'main', t('11:20'))
  assert.deepEqual([during.session.key, during.note], ['a2', 'ok'])
  // Once B2 is started, the later one that is live wins.
  const both = { a2: { started_at: A2.starts_at }, b2: { started_at: t('11:25') } }
  const after = sessionAt(all, both, 'main', t('11:30'))
  assert.deepEqual([after.session.key, after.note], ['b2', 'ok'])
  // Overlap with neither live: the later-starting one wins.
  const plain = sessionAt([A2, s('x', 'main', '10:30', '11:30')], {}, 'main', t('10:45'))
  assert.equal(plain.session.key, 'x')
})

test('a missing check-out closes at the next check-in elsewhere', () => {
  const scans = [
    { session_key: 'a', action: 'in', at: t('10:05') },
    { session_key: 'c', action: 'in', at: t('10:50') },
  ]
  const r = attendance(scans, sessions, {})
  assert.deepEqual(r.a, { in: t('10:05'), out: t('10:50'), closedBy: 'next-in' })
  assert.equal(r.c.closedBy, 'end')
})

test('a missing check-out with nothing after closes at the talk\'s end', () => {
  const r = attendance([{ session_key: 'a', action: 'in', at: t('10:05') }], sessions, {})
  assert.equal(r.a.closedBy, 'end')
  assert.equal(r.a.out, bounds(A).end)
  const live = { a: { started_at: A.starts_at } }
  const r2 = attendance([{ session_key: 'a', action: 'in', at: t('10:05') }], sessions, live)
  assert.equal(r2.a.out, A.ends_at + OVERRUN_MAX_MIN * MIN)
})

test('a next check-in later than the session\'s end is capped at the end', () => {
  const scans = [
    { session_key: 'a', action: 'in', at: t('10:05') },
    { session_key: 'b', action: 'in', at: t('14:05') },
  ]
  const r = attendance(scans, sessions, {})
  assert.deepEqual([r.a.out, r.a.closedBy], [A.ends_at, 'end'])
})

test('a real check-out wins, and an out before the in is ignored', () => {
  const scans = [
    { session_key: 'a', action: 'out', at: t('09:55') },
    { session_key: 'a', action: 'in', at: t('10:05') },
    { session_key: 'a', action: 'in', at: t('10:10') },
    { session_key: 'a', action: 'out', at: t('10:40') },
    { session_key: 'c', action: 'in', at: t('10:30') },
  ]
  const r = attendance(scans, sessions, {})
  assert.deepEqual(r.a, { in: t('10:05'), out: t('10:40'), closedBy: 'scan' })
  assert.equal(r.b, undefined)
})

test('a warm-up is not counted', () => {
  const scans = [
    { session_key: 'warm', action: 'in', at: t('09:05') },
    { session_key: 'a', action: 'in', at: t('10:05') },
  ]
  const att = attendance(scans, sessions, {})
  assert.ok(att.warm)
  assert.deepEqual(talksAttended(att, sessions), ['a'])
})

test('overrunning needs started, not ended, and more than the nudge past the slot', () => {
  const live = { started_at: A.starts_at }
  assert.equal(overrunning(A, live, A.ends_at + NUDGE_AFTER_MIN * MIN), false)
  assert.equal(overrunning(A, live, A.ends_at + NUDGE_AFTER_MIN * MIN + 1), true)
  assert.equal(overrunning(A, { ...live, ended_at: A.ends_at + MIN }, A.ends_at + 30 * MIN), false)
  assert.equal(overrunning(A, {}, A.ends_at + 30 * MIN), false)
})

test('halls to check names a hall whose talk never started', () => {
  const live = { c: { started_at: C.starts_at } }
  const rows = hallsToCheck(halls, sessions, live, A.starts_at + 8 * MIN)
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].hall.key, rows[0].session.key, rows[0].reason], ['main', 'a', 'not-started'])
  assert.deepEqual(hallsToCheck(halls, sessions, live, A.starts_at + 3 * MIN), [])
})

test('halls to check: overrunning, and not-ended when the next talk has started', () => {
  const over = hallsToCheck(halls, sessions,
    { a: { started_at: A.starts_at }, c: { started_at: C.starts_at, ended_at: C.ends_at } }, A.ends_at + 10 * MIN)
  assert.deepEqual(over.map((r) => [r.hall.key, r.session.key, r.reason]), [['main', 'a', 'overrunning']])
  // The next talk started 2 minutes into its slot while the first was never ended, inside the nudge window.
  const A2 = s('a2', 'main', '10:00', '11:00')
  const B2 = s('b2', 'main', '11:00', '12:00')
  const stuck = hallsToCheck([halls[0]], [A2, B2],
    { a2: { started_at: A2.starts_at }, b2: { started_at: B2.starts_at + 2 * MIN } }, B2.starts_at + 3 * MIN)
  assert.deepEqual(stuck.map((r) => [r.session.key, r.reason]), [['a2', 'not-ended']])
})

test('the module has no node: imports', () => {
  const text = readFileSync(new URL('../lib/day.js', import.meta.url), 'utf8')
  assert.doesNotMatch(text, /from ['"]node:/)
  assert.doesNotMatch(text, /^\s*import\s/m)
  assert.doesNotMatch(text, /Date\.now/)
})
