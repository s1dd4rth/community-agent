import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../lib/config.js'

const base = () => ({
  event: { name: 'E', start: '2027-01-01', end: '2027-01-02', timezone: 'Asia/Kolkata', venue: 'V', site: 'https://x' },
  tracks: [{ id: 'a', label: 'A' }],
  rubric: { dimensions: [{ id: 'x', label: 'X', weight: 1 }] },
  mail: { from: 'E <e@x>', provider: 'console' },
})

test('accepts a valid config', () => { assert.ok(validate(base())) })

test('rejects rubric weights that do not sum to 1', () => {
  const c = base(); c.rubric.dimensions = [{ id:'a',label:'A',weight:0.3 },{ id:'b',label:'B',weight:0.3 }]
  assert.throws(() => validate(c), /summing to 1/)
})

test('rejects a prerequisite naming a kind that does not exist', () => {
  const c = base(); c.scanKinds = [{ id:'checkin', label:'C' }, { id:'lunch', label:'L', prerequisite:'brunch' }]
  assert.throws(() => validate(c), /prerequisite/)
})

test('rejects an end date before the start', () => {
  const c = base(); c.event.end = '2026-12-31'
  assert.throws(() => validate(c), /event\.end/)
})

test('rejects duplicate track ids', () => {
  const c = base(); c.tracks = [{ id:'a',label:'A' },{ id:'a',label:'B' }]
  assert.throws(() => validate(c), /unique id/)
})

test('names every problem at once, not just the first', () => {
  const c = base(); delete c.event.name; c.mail.provider = 'carrier-pigeon'
  try { validate(c); assert.fail('should have thrown') }
  catch (e) { assert.match(e.message, /event\.name/); assert.match(e.message, /mail\.provider/) }
})

// ── the coach ────────────────────────────────────────────────────────────────

test('a config with no coach block is fine while the module is off', () => {
  assert.ok(validate(base()))
})

test('switching the coach on without saying what reviews is refused', () => {
  // Otherwise it is a silent no-op: the sweep runs, every team is "reviewed"
  // against the echo placeholder, and nothing says no model was ever called.
  const c = base(); c.modules = { coach: true }
  assert.throws(() => validate(c), /coach: expected a \{ provider \} block/)
})

test('rejects a coach provider that does not exist, and lists the ones that do', () => {
  const c = base(); c.coach = { provider: 'gpt' }
  assert.throws(() => validate(c), /coach\.provider: expected one of echo \| gemini \| adk/)
})

test('accepts each real coach provider', () => {
  for (const provider of ['echo', 'gemini', 'adk']) {
    const c = base(); c.coach = { provider }
    assert.ok(validate(c), provider)
  }
})

test('rejects a non-string model rather than sending it to the API', () => {
  const c = base(); c.coach = { provider: 'gemini', model: 3.6 }
  assert.throws(() => validate(c), /coach\.model/)
})
