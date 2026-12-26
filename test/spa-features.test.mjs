// m6. The app asks GET /api/features once and shares the answer. With no
// deadline a hung request kept every screen — /scan and /checkin included,
// which do not need it — on "Loading…", and a failure was cached for the
// page's life. src/lib/features.js is plain JS so it can be tested here.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { loadFeatures, _resetFeaturesForTests, FEATURES_TIMEOUT_MS } from '../src/lib/features.js'

beforeEach(() => _resetFeaturesForTests())

const answer = (events) => async () => ({ ok: true, json: async () => ({ events }) })

test('m6: a request that never answers is abandoned after the deadline, as null', async () => {
  assert.equal(FEATURES_TIMEOUT_MS, 5000)
  let signal = null
  const hang = (url, init) => {
    signal = init.signal
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  }
  const started = Date.now()
  assert.equal(await loadFeatures({ fetchImpl: hang, timeoutMs: 30 }), null)
  assert.ok(signal?.aborted, 'the request itself was aborted, not just ignored')
  assert.ok(Date.now() - started < 1000)
})

test('m6: a failure is not kept; the next caller asks again and gets the answer', async () => {
  let calls = 0
  const flaky = async () => {
    calls += 1
    if (calls === 1) throw new Error('offline')
    return { ok: true, json: async () => ({ events: [{ slug: 'e', modules: {} }] }) }
  }
  assert.equal(await loadFeatures({ fetchImpl: flaky }), null)
  assert.deepEqual(await loadFeatures({ fetchImpl: flaky }), [{ slug: 'e', modules: {} }])
  assert.equal(calls, 2)
  // A success IS kept: no third request.
  await loadFeatures({ fetchImpl: flaky })
  assert.equal(calls, 2)
})

test('m6: a non-2xx answer is null too, and is retried', async () => {
  let calls = 0
  const bad = async () => { calls += 1; return { ok: false, status: 503, json: async () => ({}) } }
  assert.equal(await loadFeatures({ fetchImpl: bad }), null)
  assert.deepEqual(await loadFeatures({ fetchImpl: answer([]) }), [])
  assert.equal(calls, 1)
})
