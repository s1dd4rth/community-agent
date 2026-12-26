// One config, many events: type presets, per-event modules, and the per-event
// view the hackathon code reads through.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FEATURES, presetModules, resolveModules } from '../lib/features.js'
import { listEvents, getEvent, forEvent, enabledAnywhere, pickEvent, viewFor } from '../lib/events.js'
import { validate } from '../lib/config.js'

const RUBRIC = { round: 'expo', dimensions: [{ id: 'x', label: 'X', weight: 1 }] }
const hack = (slug, tracks, extra = {}) => ({
  slug, type: 'hackathon', title: slug, start: '2027-03-06', end: '2027-03-07', tracks, rubric: RUBRIC, ...extra,
})
const cfg = (events) => ({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events,
})

test('a conference preset ticks registration, checkin and feedback, and not judging', () => {
  const m = presetModules('conference')
  assert.equal(m.judging, false)
  assert.equal(m.checkin, true)
  assert.equal(m.registration, true)
  // Feedback is keyed on the pass, so every event type is asked.
  for (const type of ['conference', 'meetup', 'hackathon']) assert.equal(presetModules(type).feedback, true, type)
  assert.equal(m.teams, false)
})

test('the hackathon preset ticks the hackathon features, and coach nowhere', () => {
  const m = presetModules('hackathon')
  for (const id of ['teams', 'proposals', 'review', 'repos', 'judging', 'scanKinds', 'milestones', 'mentorNotes', 'print']) {
    assert.equal(m[id], true, id)
  }
  for (const type of ['hackathon', 'conference', 'meetup']) assert.equal(presetModules(type).coach, false, type)
  assert.deepEqual(Object.keys(m).sort(), FEATURES.map((f) => f.id).sort())
})

test('overrides win over the preset', () => {
  const m = resolveModules('conference', { judging: true, teams: true })
  assert.equal(m.judging, true)
  assert.equal(m.teams, true)
  assert.equal(resolveModules('hackathon', { print: false }).print, false)
})

test('a feature without its dependency is refused', () => {
  assert.throws(() => resolveModules('meetup', { judging: true }), /modules.judging needs teams/)
  // Each of these reads participants, a teams table.
  assert.throws(() => resolveModules('conference', { scanKinds: true }), /modules.scanKinds needs teams/)
  assert.throws(() => resolveModules('conference', { print: true }), /modules.print needs teams/)
  // Feedback needs somebody to ask: a registration, an import or a team.
  assert.throws(() => resolveModules('conference', { registration: false, checkin: false, feedback: true }), /modules.feedback needs registration or import or teams/)
})

test('an unknown slug names the real ones', () => {
  const c = cfg([
    { slug: 'meetup-apr', title: 'April', start: '2027-04-10' },
    hack('hack-27', [{ id: 'a', label: 'A' }]),
  ])
  assert.throws(() => getEvent(c, 'x'), /No event "x". Events: hack-27, meetup-apr/)
  assert.equal(getEvent(c, 'meetup-apr').type, 'meetup', 'type defaults to meetup')
  assert.equal(getEvent(c, 'meetup-apr').timezone, 'Asia/Kolkata', 'timezone defaults to the config-wide one')
})

test('forEvent exposes the hackathon blocks of that event only', () => {
  const c = cfg([
    hack('h1', [{ id: 'one', label: 'One' }]),
    hack('h2', [{ id: 'two', label: 'Two' }], { scanKinds: [{ id: 'checkin', label: 'Check-in' }] }),
  ])
  const v1 = forEvent(c, 'h1')
  const v2 = forEvent(c, 'h2')
  assert.deepEqual(v1.tracks.map((t) => t.id), ['one'])
  assert.deepEqual(v2.tracks.map((t) => t.id), ['two'])
  assert.equal(v1.scanKinds, undefined)
  assert.equal(v2.scanKinds.length, 1)
  assert.equal(v1.event.slug, 'h1')
  assert.equal(v1.modules.judging, true)
  // Config-wide blocks travel with every view.
  assert.equal(v2.mail.provider, 'console')
  assert.equal(v2.site.name, 'Example Community')
})

test('slugs must be unique and url-safe', () => {
  const dup = cfg([{ slug: 'a', title: 'A', start: '2027-01-01' }, { slug: 'a', title: 'B', start: '2027-01-02' }])
  assert.throws(() => validate(dup), /events\[1\]\.slug/)
  const unsafe = cfg([{ slug: 'ok', title: 'A', start: '2027-01-01' }, { slug: 'Not Safe!', title: 'B', start: '2027-01-02' }])
  assert.throws(() => validate(unsafe), /events\[1\]\.slug/)
})

test('hackathon blocks are required only when judging is on', () => {
  assert.ok(validate(cfg([{ slug: 'm', type: 'meetup', title: 'M', start: '2027-01-01' }])))
  const noRubric = cfg([{ slug: 'h', type: 'hackathon', title: 'H', start: '2027-01-01', tracks: [{ id: 'a', label: 'A' }],
    modules: { judging: true } }])
  assert.throws(() => validate(noRubric), /events\[0\]\.rubric/)
})

test('an unmet dependency is reported against the event that has it', () => {
  const c = cfg([{ slug: 'm', title: 'M', start: '2027-01-01', modules: { judging: true } }])
  assert.throws(() => validate(c), /events\[0\]\.modules: modules.judging needs teams/)
})

test('listEvents sorts by start', () => {
  const c = cfg([
    { slug: 'later', title: 'L', start: '2027-06-01' },
    { slug: 'sooner', title: 'S', start: '2027-02-01' },
  ])
  assert.deepEqual(listEvents(c).map((e) => e.slug), ['sooner', 'later'])
})

test('enabledAnywhere asks every event', () => {
  const c = cfg([{ slug: 'm', title: 'M', start: '2027-01-01' }])
  assert.equal(enabledAnywhere(c, 'judging'), false)
  assert.equal(enabledAnywhere(c, 'checkin'), true)
  c.events.push(hack('h', [{ id: 'a', label: 'A' }]))
  assert.equal(enabledAnywhere(c, 'judging'), true)
})

test('no slug picks the only event with the feature, otherwise names them all', () => {
  const c = cfg([{ slug: 'm', title: 'M', start: '2027-01-01' }, hack('h', [{ id: 'a', label: 'A' }])])
  assert.deepEqual(pickEvent(c, null, 'judging'), { slug: 'h' })
  assert.deepEqual(pickEvent(c, '', 'registration'), { error: 'event_required', events: ['m', 'h'] })
  assert.deepEqual(pickEvent(c, 'm', 'registration'), { slug: 'm' })
  assert.deepEqual(pickEvent(c, 'nope', 'registration'), { error: 'unknown_event', events: ['m', 'h'] })
})

test('a named event with the feature off is not found, not served', () => {
  const c = cfg([{ slug: 'm', title: 'M', start: '2027-01-01' }, hack('h', [{ id: 'a', label: 'A' }])])
  assert.deepEqual(pickEvent(c, 'm', 'judging'), { error: 'not_found' })
  assert.throws(() => viewFor(c, 'm', 'judging'), /does not have judging switched on/)
})

test('the events offered are only those that can serve the request', () => {
  const c = cfg([
    { slug: 'm', title: 'M', start: '2027-01-01' },
    hack('h1', [{ id: 'a', label: 'A' }]),
    hack('h2', [{ id: 'a', label: 'A' }]),
  ])
  assert.deepEqual(pickEvent(c, null, 'judging'), { error: 'event_required', events: ['h1', 'h2'] })
  assert.deepEqual(pickEvent(c, 'nope', 'judging'), { error: 'unknown_event', events: ['h1', 'h2'] })
})

test('the example config is one community with three events', async () => {
  const { default: example } = await import('../community.config.example.js')
  assert.ok(validate(example))
  const events = listEvents(example)
  assert.equal(events.length, 3)
  assert.deepEqual(events.map((e) => e.type).sort(), ['conference', 'hackathon', 'meetup'])
  assert.ok(getEvent(example, 'riverside-conf-27'))
  assert.equal(getEvent(example, 'build-for-good-27').type, 'hackathon')
  assert.equal(example.event, undefined)
  assert.equal(example.site.events, undefined)
})

// m5. An invalid config switched every feature off in silence: each route
// answered 404 and nothing said why.
test('m5: an invalid config is reported once per process, and still switches nothing on', async () => {
  const { enabledNow, _resetWarningsForTests } = await import('../lib/events.js')
  _resetWarningsForTests?.()
  const said = []
  const realError = console.error
  console.error = (...a) => said.push(a.join(' '))
  const before = process.env.COMMUNITY_CONFIG_JSON
  try {
    const bad = { events: [{ slug: 'Bad Slug', type: 'meetup', title: 'x', start: 'soon' }] }
    assert.equal(enabledAnywhere(bad, 'registration'), false)
    assert.equal(enabledAnywhere(bad, 'checkin'), false)
    process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(bad)
    assert.equal(await enabledNow('registration'), false)
    assert.equal(said.length, 1, said.join('\n---\n'))
    assert.match(said[0], /^features: the config is not valid, so every feature is off until it is fixed\.\nevents are not valid:\n {2}events\[0\]/)
  } finally {
    console.error = realError
    if (before === undefined) Reflect.deleteProperty(process.env, 'COMMUNITY_CONFIG_JSON')
    else process.env.COMMUNITY_CONFIG_JSON = before
  }
})

test('the six conference-day features are pre-ticked for a conference only, with their needs', () => {
  const ids = ['agenda', 'talkCheckin', 'ratings', 'missedScans', 'speakers', 'crew']
  const conf = presetModules('conference')
  for (const id of ids) {
    assert.equal(conf[id], true, id)
    assert.equal(presetModules('meetup')[id], false, id)
    assert.equal(presetModules('hackathon')[id], false, id)
  }
  assert.deepEqual(FEATURES.find((f) => f.id === 'agenda').tables, ['halls', 'sessions'])
  // Talk check-in needs an agenda, and somebody registered to check in.
  assert.throws(() => resolveModules('conference', { agenda: false }), /talkCheckin needs agenda/)
  assert.throws(() => resolveModules('meetup', { talkCheckin: true, agenda: true, registration: false }), /needs registration or import/)
  assert.throws(() => resolveModules('conference', { talkCheckin: false }), /ratings needs talkCheckin/)
})
