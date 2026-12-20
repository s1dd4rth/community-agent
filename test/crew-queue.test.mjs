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

test('outcome: stored and unacceptable passes leave; offline, 401 and 5xx stay', () => {
  assert.equal(q.outcome(200), 'done')
  assert.equal(q.outcome(400), 'done')
  assert.equal(q.outcome(404), 'done')
  for (const s of [401, 500, 502, 0]) assert.equal(q.outcome(s), 'retry')
})
