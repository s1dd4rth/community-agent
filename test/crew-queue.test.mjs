// The crew phone's offline scan queue, run under node with a stub localStorage.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
}
const q = await import('../src/lib/crewQueue.js')
beforeEach(() => { store.clear(); q.setScope('aaaa') })

test('a queued scan survives a reload, keeps its id, and is queued once', () => {
  q.enqueue({ id: 'scan-0001', pass: 'https://example.org/pass?r=1&s=x', action: 'in', at: 5 })
  q.enqueue({ id: 'scan-0001', pass: 'https://example.org/pass?r=1&s=x', action: 'in', at: 9 })
  assert.deepEqual(q.pending(), [{ id: 'scan-0001', pass: 'https://example.org/pass?r=1&s=x', action: 'in', at: 5 }])
  assert.equal(q.pendingCount(), 1)
})

test('only the acknowledged scan leaves the queue', () => {
  for (const id of ['scan-0001', 'scan-0002']) q.enqueue({ id, pass: 'p', action: 'out', at: 1 })
  q.acknowledge('scan-0001')
  assert.deepEqual(q.pending().map((s) => s.id), ['scan-0002'])
  q.acknowledge('nope')
  assert.equal(q.pendingCount(), 1)
})

test('queues are per link', () => {
  q.enqueue({ id: 'scan-0001', pass: 'p', action: 'in', at: 1 })
  q.setScope('bbbb')
  assert.equal(q.pendingCount(), 0)
})

test('outcome: each reply decides whether the scan stays', () => {
  assert.equal(q.outcome(200), 'done')
  assert.equal(q.outcome(400, 'bad_pass'), 'bad-pass')
  assert.equal(q.outcome(404, 'pass_not_found'), 'bad-pass')
  assert.equal(q.outcome(403, 'forbidden'), 'forbidden')
  assert.equal(q.outcome(404, 'not_found'), 'off')
  assert.equal(q.outcome(401), 'revoked')
  for (const s of [500, 502, 0]) assert.equal(q.outcome(s), 'retry')
  assert.deepEqual(['done', 'bad-pass', 'forbidden', 'off', 'revoked', 'retry'].filter(q.leaves), ['done', 'bad-pass', 'forbidden'])
})

test('a storage that throws still holds the queue for this session', () => {
  const real = globalThis.localStorage
  globalThis.localStorage = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
  try {
    q.setScope('cccc')
    q.enqueue({ id: 'scan-0009', pass: 'p', action: 'in', at: 1 })
    assert.equal(q.pendingCount(), 1)
    q.acknowledge('scan-0009')
    assert.equal(q.pendingCount(), 0)
  } finally { globalThis.localStorage = real }
})

test('with storage blocked, a queued scan is pending and acknowledge removes it', () => {
  const real = globalThis.localStorage
  const boom = () => { throw new Error('blocked') }
  globalThis.localStorage = { getItem: boom, setItem: boom, removeItem: boom }
  try {
    q.setScope('blk1')
    q.enqueue({ id: 'scan-0001', pass: 'p', action: 'in', at: 1 })
    assert.equal(q.pendingCount(), 1)
    q.acknowledge('scan-0001')
    assert.equal(q.pendingCount(), 0)
  } finally { globalThis.localStorage = real }
})

test('with only setItem throwing, an acknowledged scan leaves the queue', () => {
  const real = globalThis.localStorage
  globalThis.localStorage = { getItem: (k) => real.getItem(k), setItem: () => { throw new Error('full') }, removeItem: () => {} }
  try {
    q.setScope('full1')
    q.enqueue({ id: 'scan-0001', pass: 'p', action: 'in', at: 1 })
    q.enqueue({ id: 'scan-0002', pass: 'p', action: 'in', at: 2 })
    q.acknowledge('scan-0001')
    assert.deepEqual(q.pending().map((s) => s.id), ['scan-0002'])
  } finally { globalThis.localStorage = real }
})

test('one failed read does not overwrite scans already in storage', () => {
  q.setScope('blip2')
  store.set('ca_crew_blip2_queue', JSON.stringify([{ id: 'scan-0001', pass: 'p', action: 'in', at: 1 }]))
  const real = globalThis.localStorage
  let once = true
  globalThis.localStorage = { ...real, getItem: (k) => { if (once) { once = false; throw new Error('blip') } return real.getItem(k) } }
  try {
    q.enqueue({ id: 'scan-0002', pass: 'p', action: 'in', at: 2 })
    assert.deepEqual(q.pending().map((s) => s.id).sort(), ['scan-0001', 'scan-0002'])
  } finally { globalThis.localStorage = real }
  assert.deepEqual(JSON.parse(store.get('ca_crew_blip2_queue')).map((s) => s.id).sort(), ['scan-0001', 'scan-0002'])
})

test('corrupt JSON in storage is treated as empty and healed by the next write, not blind', () => {
  q.setScope('junk2')
  store.set('ca_crew_junk2_queue', '{not json')
  assert.equal(q.pendingCount(), 0)
  q.enqueue({ id: 'scan-0003', pass: 'p', action: 'in', at: 3 })
  assert.deepEqual(JSON.parse(store.get('ca_crew_junk2_queue')).map((s) => s.id), ['scan-0003'])
})
