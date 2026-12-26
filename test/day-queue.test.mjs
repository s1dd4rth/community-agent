// The day app's offline queue and merge, run under node with a stub localStorage.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
}
const q = await import('../src/lib/dayQueue.js')

beforeEach(() => { store.clear(); q.setEvent('conf-27') })

test('queued scans survive a reload, keyed by event, and an id is queued once', () => {
  q.enqueue({ id: 'scan-0001', code: 'CA1.conf-27.main.in.abc', at: 10 })
  q.enqueue({ id: 'scan-0001', code: 'CA1.conf-27.main.in.abc', at: 10 })
  assert.deepEqual([...store.keys()], ['ca_day_conf-27_scans'])
  assert.equal(q.pending().scans.length, 1)
  q.setEvent('other')
  assert.equal(q.pendingCount(), 0)
})

test('acknowledge drops only what the server named', () => {
  for (const id of ['scan-0001', 'scan-0002', 'scan-0003']) q.enqueue({ id, code: 'CA1.conf-27.main.in.abc', at: 1 })
  q.acknowledge({ scans: ['scan-0001', 'scan-0003'], ratings: [], missed: [] })
  assert.deepEqual(q.pending().scans.map((s) => s.id), ['scan-0002'])
  q.acknowledge(undefined)
  assert.equal(q.pendingCount(), 1)
})

test('merge keeps local scans the server has not seen and adds server scans the phone lost', () => {
  const local = [
    { id: 'scan-local1', code: 'CA1.conf-27.lab.out.abc', at: 300 },
    { id: 'scan-shared', code: 'CA1.conf-27.main.in.abc', at: 100 },
  ]
  const server = [
    { id: 'scan-lost01', hall_key: 'main', session_key: 'a', action: 'in', at: 50, note: 'ok' },
    { id: 'scan-shared', hall_key: 'main', session_key: 'a', action: 'in', at: 100, note: 'ok' },
  ]
  const merged = q.merge(local, server)
  assert.deepEqual(merged.map((s) => s.id), ['scan-lost01', 'scan-shared', 'scan-local1'])
  assert.deepEqual(merged.map((s) => s.pending), [false, false, true])
  assert.equal(merged[1].session_key, 'a', 'the server version of a shared scan wins')
  assert.deepEqual([merged[2].hall_key, merged[2].action], ['lab', 'out'])
  assert.deepEqual(q.merge([], []), [])
})

test('a rating re-made after the one the server acknowledged stays queued', () => {
  store.set('ca_day_conf-27_ratings', JSON.stringify([
    { session_key: 'a', stars: 4, rated_at: 200 },
    { session_key: 'b', stars: 5, rated_at: 100 },
    { session_key: 'c', stars: 3, rated_at: 100 },
  ]))
  q.acknowledge({ ratings: [{ session_key: 'a', rated_at: 100 }, { session_key: 'b', rated_at: 100 }, { session_key: 'c', rated_at: null }] })
  assert.deepEqual(q.pending().ratings.map((r) => r.session_key), ['a'])
})

test('a scan id fits what the server accepts, with and without crypto.randomUUID', () => {
  const ok = /^[\w-]{8,64}$/
  assert.match(q.newScanId(), ok)
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true })
  try { assert.match(q.newScanId(), ok) } finally { Object.defineProperty(globalThis, 'crypto', real) }
})

test('enqueueRating keeps one rating per talk, the newest', () => {
  store.set('ca_day_conf-27_ratings', JSON.stringify([]))
  q.enqueueRating({ session_key: 'a', stars: 3, tags: ['Clear'], comment: 'ok', rated_at: 100 })
  q.enqueueRating({ session_key: 'b', stars: 5, rated_at: 110 })
  q.enqueueRating({ session_key: 'a', stars: 4, tags: [], comment: '', rated_at: 200 })
  assert.deepEqual(q.pending().ratings.map((r) => [r.session_key, r.stars, r.rated_at]), [['b', 5, 110], ['a', 4, 200]])
})

test('a missed-scan report is queued once by id, counted, and leaves when the server names it', () => {
  q.enqueueMissed({ id: 'report-0001', session: 'm1', action: 'in', note: 'door jammed' })
  q.enqueueMissed({ id: 'report-0001', session: 'm1', action: 'in', note: 'again' })
  q.enqueueMissed({ id: 'report-0002', session: 'm1', action: 'out' })
  assert.deepEqual(q.pending().missed.map((m) => m.id), ['report-0001', 'report-0002'])
  assert.equal(q.pending().missed[0].note, 'door jammed')
  assert.equal(q.pendingCount(), 2)
  q.acknowledge({ scans: [], ratings: [], missed: ['report-0001'] })
  assert.deepEqual(q.pending().missed.map((m) => m.id), ['report-0002'])
})

test('with storage blocked, a queued scan is still pending and acknowledge still removes it', () => {
  const real = globalThis.localStorage
  const boom = () => { throw new Error('blocked') }
  globalThis.localStorage = { getItem: boom, setItem: boom, removeItem: boom }
  try {
    q.setEvent('blocked-ev')
    q.enqueue({ id: 'scan-0001', code: 'CA1.x.main.in.abc', at: 1 })
    assert.deepEqual(q.pending().scans.map((s) => s.id), ['scan-0001'])
    q.acknowledge({ scans: ['scan-0001'] })
    assert.equal(q.pendingCount(), 0)
  } finally { globalThis.localStorage = real }
})

test('with only setItem throwing, the queue still reads back and drains', () => {
  const real = globalThis.localStorage
  globalThis.localStorage = { getItem: (k) => real.getItem(k), setItem: () => { throw new Error('full') }, removeItem: () => {} }
  try {
    q.setEvent('full-ev')
    q.enqueue({ id: 'scan-0001', code: 'CA1.x.main.in.abc', at: 1 })
    q.enqueue({ id: 'scan-0002', code: 'CA1.x.main.in.abc', at: 2 })
    assert.equal(q.pendingCount(), 2)
    q.acknowledge({ scans: ['scan-0001'] })
    assert.deepEqual(q.pending().scans.map((s) => s.id), ['scan-0002'])
  } finally { globalThis.localStorage = real }
})

test('a poster scan made before the first /api/day stays pending under the right event', () => {
  q.setEvent('')
  q.adoptEventFromCode('CA1.conf-27.main.in.abcdefghij')
  q.enqueue({ id: 'scan-0001', code: 'CA1.conf-27.main.in.abcdefghij', at: 5 })
  assert.deepEqual([...store.keys()], ['ca_day_conf-27_scans'])
  q.setEvent('conf-27') // /api/day answers
  assert.deepEqual(q.pending().scans.map((s) => s.id), ['scan-0001'])
})

test('items queued under the empty event move to the real event when setEvent runs', () => {
  q.setEvent('')
  q.enqueue({ id: 'scan-0002', code: 'CA1.conf-27.main.in.abcdefghij', at: 5 })
  q.enqueueMissed({ id: 'miss-0001', session: 'a', action: 'in' })
  q.setEvent('conf-27')
  assert.deepEqual(q.pending().scans.map((s) => s.id), ['scan-0002'])
  assert.equal(q.pending().missed.length, 1)
  q.setEvent('')
  assert.equal(q.pendingCount(), 0, 'nothing left under the empty key')
})

test('one failed read does not overwrite scans already in storage', () => {
  // Written by an earlier page load or another tab: this module's mirror has never seen it.
  q.setEvent('blip-ev')
  store.set('ca_day_blip-ev_scans', JSON.stringify([{ id: 'scan-0001', code: 'CA1.blip-ev.main.in.abc', at: 1 }]))
  const real = globalThis.localStorage
  let once = true
  globalThis.localStorage = { ...real, getItem: (k) => { if (once) { once = false; throw new Error('blip') } return real.getItem(k) } }
  try {
    q.enqueue({ id: 'scan-0002', code: 'CA1.blip-ev.main.in.abc', at: 2 })
    assert.deepEqual(q.pending().scans.map((s) => s.id).sort(), ['scan-0001', 'scan-0002'])
  } finally { globalThis.localStorage = real }
  assert.deepEqual(JSON.parse(store.get('ca_day_blip-ev_scans')).map((s) => s.id).sort(), ['scan-0001', 'scan-0002'])
})

test('corrupt JSON in storage is treated as empty and healed by the next write, not blind', () => {
  q.setEvent('junk-ev')
  store.set('ca_day_junk-ev_scans', '{not json')
  assert.equal(q.pendingCount(), 0)
  q.enqueue({ id: 'scan-0003', code: 'CA1.junk-ev.main.in.abc', at: 3 })
  assert.deepEqual(JSON.parse(store.get('ca_day_junk-ev_scans')).map((s) => s.id), ['scan-0003'])
})
