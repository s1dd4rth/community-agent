import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../lib/config.js'

const base = () => ({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  events: [{
    slug: 'e', type: 'hackathon', title: 'E', start: '2027-01-01', end: '2027-01-02', venue: 'V',
    tracks: [{ id: 'a', label: 'A' }],
    rubric: { dimensions: [{ id: 'x', label: 'X', weight: 1 }] },
  }],
  mail: { from: 'E <e@x>', provider: 'console' },
})
const ev = (c) => c.events[0]

test('accepts a valid config', () => { assert.ok(validate(base())) })

test('rejects rubric weights that do not sum to 1', () => {
  const c = base(); ev(c).rubric.dimensions = [{ id:'a',label:'A',weight:0.3 },{ id:'b',label:'B',weight:0.3 }]
  assert.throws(() => validate(c), /summing to 1/)
})

test('rejects a prerequisite naming a kind that does not exist', () => {
  const c = base(); ev(c).scanKinds = [{ id:'checkin', label:'C' }, { id:'lunch', label:'L', prerequisite:'brunch' }]
  assert.throws(() => validate(c), /prerequisite/)
})

test('rejects an end date before the start', () => {
  const c = base(); ev(c).end = '2026-12-31'
  assert.throws(() => validate(c), /events\[0\]\.end/)
})

test('rejects duplicate track ids', () => {
  const c = base(); ev(c).tracks = [{ id:'a',label:'A' },{ id:'a',label:'B' }]
  assert.throws(() => validate(c), /unique id/)
})

test('the community-wide blocks are checked once, not per event', () => {
  const c = base(); delete c.timezone; delete c.site.url
  try { validate(c); assert.fail('should have thrown') }
  catch (e) { assert.match(e.message, /^  timezone:/m); assert.match(e.message, /site\.url/) }
})

test('a rubric problem names the event it is in', () => {
  const c = base(); c.events.push({ ...structuredClone(ev(c)), slug: 'f' })
  c.events[1].rubric.dimensions[0].weight = 0.5
  assert.throws(() => validate(c), /events\[1\]\.rubric\.dimensions\[\]\.weight: expected weights summing to 1/)
})

test('names every problem at once, not just the first', () => {
  const c = base(); delete ev(c).title; c.mail.provider = 'carrier-pigeon'
  try { validate(c); assert.fail('should have thrown') }
  catch (e) { assert.match(e.message, /events\[0\]\.title/); assert.match(e.message, /mail\.provider/) }
})

// ── the coach ────────────────────────────────────────────────────────────────

test('a config with no coach block is fine while the module is off', () => {
  assert.ok(validate(base()))
})

test('switching the coach on without saying what reviews is refused', () => {
  // Otherwise it is a silent no-op: the sweep runs, every team is "reviewed"
  // against the echo placeholder, and nothing says no model was ever called.
  const c = base(); ev(c).modules = { coach: true }
  assert.throws(() => validate(c), /events\[0\]\.coach: expected a \{ provider \} block/)
})

test('rejects a coach provider that does not exist, and lists the ones that do', () => {
  const c = base(); ev(c).coach = { provider: 'gpt' }
  assert.throws(() => validate(c), /events\[0\]\.coach\.provider: expected one of echo \| gemini \| adk/)
})

test('accepts each real coach provider', () => {
  for (const provider of ['echo', 'gemini', 'adk']) {
    const c = base(); ev(c).coach = { provider }
    assert.ok(validate(c), provider)
  }
})

test('rejects a non-string model rather than sending it to the API', () => {
  const c = base(); ev(c).coach = { provider: 'gemini', model: 3.6 }
  assert.throws(() => validate(c), /events\[0\]\.coach\.model/)
})

// ── config from the environment ──────────────────────────────────────────────
// Added after the first deploy 500'd on every route: the config file is
// gitignored, and pointing at the committed example did not help either because
// a dynamically-imported path is invisible to the bundler's file tracing.

import { loadConfig, _resetForTests } from '../lib/config.js'

const validJson = () => JSON.stringify(base())

test('COMMUNITY_CONFIG_JSON is used when set, with no file present', async () => {
  _resetForTests()
  process.env.COMMUNITY_CONFIG_JSON = validJson()
  process.env.COMMUNITY_CONFIG = 'no/such/file/anywhere.js'
  try {
    const c = await loadConfig()
    assert.equal(c.events[0].title, 'E')
  } finally {
    delete process.env.COMMUNITY_CONFIG_JSON
    delete process.env.COMMUNITY_CONFIG
    _resetForTests()
  }
})

test('an invalid config in the environment is rejected, not half-applied', async () => {
  _resetForTests()
  const bad = base(); delete bad.events[0].title
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(bad)
  try {
    await assert.rejects(() => loadConfig(), /events\[0\]\.title/)
  } finally {
    delete process.env.COMMUNITY_CONFIG_JSON
    _resetForTests()
  }
})

test('malformed JSON names the variable rather than failing obscurely', async () => {
  _resetForTests()
  process.env.COMMUNITY_CONFIG_JSON = '{ "event": '
  try {
    await assert.rejects(() => loadConfig(), /COMMUNITY_CONFIG_JSON is not valid JSON/)
  } finally {
    delete process.env.COMMUNITY_CONFIG_JSON
    _resetForTests()
  }
})

test('the file path still works when the environment is empty', async () => {
  _resetForTests()
  delete process.env.COMMUNITY_CONFIG_JSON
  process.env.COMMUNITY_CONFIG = 'community.config.example.js'
  try {
    const c = await loadConfig()
    assert.ok(c.events.length, 'the example config still loads from disk')
  } finally {
    delete process.env.COMMUNITY_CONFIG
    _resetForTests()
  }
})

// I8. A buildathon-agent config kept its one event in top-level blocks. It
// validated with zero events, and every feature was quietly off.
test('I8: a buildathon-shaped config is rejected, each old block named with where it went', () => {
  const old = {
    timezone: 'Asia/Kolkata',
    event: { name: 'Build for Good 2027', start: '2027-03-06', end: '2027-03-07' },
    site: { name: 'Example Community', url: 'https://example.org', events: [{ slug: 'm', title: 'M', start: '2027-04-18' }] },
    tracks: [{ id: 'a', label: 'A' }],
    rubric: { dimensions: [{ id: 'x', label: 'X', weight: 1 }] },
    awards: {},
    scanKinds: [{ id: 'checkin', label: 'Check-in' }],
    milestones: [],
    modules: { milestones: true },
    mail: { from: 'E <e@x>', provider: 'console' },
  }
  let message = ''
  try { validate(old) } catch (e) { message = e.message }
  for (const key of ['event', 'tracks', 'rubric', 'awards', 'scanKinds', 'milestones', 'modules', 'site.events']) {
    assert.ok(message.includes(`  ${key} moved into events[] — see docs/MIGRATION.md (From buildathon-agent)`), `${key}: ${message}`)
  }
  // One stray block is enough to refuse.
  const c = base(); c.scanKinds = []
  assert.throws(() => validate(c), /^Error: community\.config\.js is not valid:\n {2}scanKinds moved into events\[\]/)
})

// m7. A module value that is not a boolean was coerced with `=== true`, so
// "yes" or 1 quietly switched a feature off.
test('m7: a non-boolean module value is refused by name', () => {
  for (const v of ['yes', 1, 'true', null, 0]) {
    const c = base(); ev(c).modules = { feedback: v }
    assert.throws(() => validate(c), (e) => e.message.includes(`modules.feedback: expected true or false, got ${JSON.stringify(v)}`), JSON.stringify(v))
  }
  const ok = base(); ev(ok).modules = { feedback: false, checkin: true }
  assert.ok(validate(ok))
})
