// The agenda: halls and sessions per event, from config to the database.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests, db } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { validate } from '../lib/config.js'
import { listEvents } from '../lib/events.js'
import { zonedInstant, agendaFromConfig, upsertAgenda, listAgenda, syncAgendas } from '../lib/agenda.js'

const HALLS = [{ key: 'main', name: 'Main Hall' }, { key: 'studio', name: 'Studio', place: 'First floor' }]
const SESSIONS = [
  { hall: 'main', start: '09:30', end: '10:00', title: 'Welcome', kind: 'keynote', countable: false },
  { hall: 'main', start: '10:00', end: '10:45', title: 'Talk one' },
  { hall: 'studio', start: '10:00', end: '10:45', title: 'Talk two' },
  { hall: 'main', start: '11:00', end: '11:30', title: 'Tea', kind: 'break' },
  { hall: 'main', start: '15:00', end: '15:45', title: 'Talk three' },
  { hall: 'studio', start: '15:00', end: '16:30', title: 'Workshop', kind: 'workshop' },
]
const cfg = (events) => ({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events,
})
const meetup = { slug: 'first-meetup', title: 'First Meetup', start: '2027-03-01' }
const conf = (agenda = { halls: HALLS, sessions: SESSIONS }) => ({
  slug: 'example-conf-27', type: 'conference', title: 'Example Conf', start: '2027-03-14', agenda,
})
const eventOf = (config, slug = 'example-conf-27') => listEvents(config).find((e) => e.slug === slug)

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(cfg([conf()]))
})
beforeEach(async () => { await pg.exec('delete from sessions; delete from halls') })

test('zonedInstant reads wall-clock time in the zone, across DST', () => {
  assert.equal(zonedInstant('2027-03-14', '09:30', 'Asia/Kolkata').toISOString(), '2027-03-14T04:00:00.000Z')
  // Clocks skip 01:00-02:00 on 28 March; 02:30 is BST, so 01:30Z, not 00:30Z.
  assert.equal(zonedInstant('2027-03-28', '02:30', 'Europe/London').toISOString(), '2027-03-28T01:30:00.000Z')
  // A time inside the gap resolves forward.
  assert.equal(zonedInstant('2027-03-28', '01:30', 'Europe/London').toISOString(), '2027-03-28T01:30:00.000Z')
  // The hour that repeats in autumn takes the later occurrence (GMT).
  assert.equal(zonedInstant('2027-10-31', '01:30', 'Europe/London').toISOString(), '2027-10-31T01:30:00.000Z')
  // Before and after the change keep their own offsets.
  assert.equal(zonedInstant('2027-03-27', '12:00', 'Europe/London').toISOString(), '2027-03-27T12:00:00.000Z')
  assert.equal(zonedInstant('2027-03-29', '12:00', 'Europe/London').toISOString(), '2027-03-29T11:00:00.000Z')
})

test('a session key defaults to hall-date-time', () => {
  const { sessions } = agendaFromConfig(eventOf(cfg([conf()])))
  assert.equal(sessions[0].key, 'main-20270314-0930')
  assert.equal(sessions[0].starts_at.toISOString(), '2027-03-14T04:00:00.000Z')
  const keyed = agendaFromConfig(eventOf(cfg([conf({ halls: HALLS, sessions: [{ ...SESSIONS[1], key: 'opener', date: '2027-03-15' }] })])))
  assert.equal(keyed.sessions[0].key, 'opener')
  assert.equal(keyed.sessions[0].starts_at.toISOString(), '2027-03-15T04:30:00.000Z')
})

test('config validation names the bad field', () => {
  const sessions = [SESSIONS[0], SESSIONS[1], { ...SESSIONS[2], hall: 'nope' }]
  assert.throws(() => validate(cfg([meetup, conf({ halls: HALLS, sessions })])),
    /events\[1\]\.agenda\.sessions\[2\]\.hall: no hall "nope"/)
  const backwards = [{ hall: 'main', start: '10:00', end: '09:00', title: 'Backwards' }]
  assert.throws(() => validate(cfg([conf({ halls: HALLS, sessions: backwards })])), /events\[0\]\.agenda\.sessions\[0\]\.end:/)
  assert.throws(() => validate(cfg([conf({ halls: [], sessions: [] })])), /events\[0\]\.agenda\.halls:/)
  assert.doesNotThrow(() => validate(cfg([meetup, conf()])))
})

test('config speakers are validated: unique keys, a real email, and sessions name only listed speakers', () => {
  const sessions = [{ hall: 'main', start: '10:00', end: '10:45', title: 'Talk', speakers: ['x'] }]
  assert.throws(() => validate(cfg([meetup, conf({ halls: HALLS, sessions })])),
    /events\[1\]\.agenda\.sessions\[0\]\.speakers\[0\]: no speaker "x"/)
  const people = [{ key: 'x', name: 'X Person' }, { key: 'x', name: 'Again' }]
  assert.throws(() => validate(cfg([conf({ halls: HALLS, speakers: people, sessions: [] })])), /agenda\.speakers\[1\]\.key: expected a key no other speaker has/)
  const mistyped = [{ key: 'x', name: 'X Person', email: 'x@gmail.con' }]
  assert.throws(() => validate(cfg([conf({ halls: HALLS, speakers: mistyped, sessions: [] })])), /speakers\[0\]\.email: "x@gmail\.con" looks mistyped/)
  assert.doesNotThrow(() => validate(cfg([conf({ halls: HALLS, speakers: [{ key: 'x', name: 'X Person', email: 'x@example.org' }], sessions })])))
})

test('a config session date must be a real day', () => {
  for (const date of ['2027-02-30', '2027-13-01', '2027-00-10']) {
    const sessions = [{ hall: 'main', date, start: '10:00', end: '10:45', title: 'Talk' }]
    assert.throws(() => validate(cfg([conf({ halls: HALLS, sessions })])), /events\[0\]\.agenda\.sessions\[0\]\.date:/, date)
  }
})

test('a plain list of { at, title } is still the event page running order', () => {
  const running = [{ at: '09:30', title: 'Doors' }]
  assert.doesNotThrow(() => validate(cfg([{ ...conf(), agenda: running }])))
  assert.deepEqual(agendaFromConfig(eventOf(cfg([{ ...conf(), agenda: running }]))).sessions, [])
})

test('upsert is idempotent', async () => {
  const rows = agendaFromConfig(eventOf(cfg([conf()])))
  const first = await upsertAgenda('example-conf-27', rows, { source: 'config' })
  assert.deepEqual(first, { added: 6, updated: 0, unchanged: 0, removed: [] })
  const second = await upsertAgenda('example-conf-27', rows, { source: 'config' })
  assert.deepEqual(second, { added: 0, updated: 0, unchanged: 6, removed: [] })
  assert.equal((await pg.query('select count(*)::int n from halls')).rows[0].n, 2)
})

test('a changed session is updated, in place', async () => {
  const rows = agendaFromConfig(eventOf(cfg([conf()])))
  await upsertAgenda('example-conf-27', rows)
  const edited = { ...rows, sessions: rows.sessions.map((s, i) => (i === 1 ? { ...s, title: 'Talk one, retitled' } : s)) }
  assert.deepEqual(await upsertAgenda('example-conf-27', edited), { added: 0, updated: 1, unchanged: 5, removed: [] })
  const { sessions } = await listAgenda('example-conf-27')
  assert.equal(sessions.find((s) => s.key === 'main-20270314-1000').title, 'Talk one, retitled')
})

test('a session dropped from the input is withdrawn, not deleted', async () => {
  const rows = agendaFromConfig(eventOf(cfg([conf()])))
  await upsertAgenda('example-conf-27', rows)
  const fewer = { ...rows, sessions: rows.sessions.filter((s) => s.key !== 'main-20270314-1500') }
  const r = await upsertAgenda('example-conf-27', fewer)
  assert.deepEqual(r.removed, ['main-20270314-1500'])
  const row = (await pg.query(`select status from sessions where key = 'main-20270314-1500'`)).rows[0]
  assert.equal(row.status, 'withdrawn')
  assert.equal((await listAgenda('example-conf-27')).sessions.length, 5)
  // Saying nothing more about it again does not withdraw it twice.
  assert.deepEqual((await upsertAgenda('example-conf-27', fewer)).removed, [])
  // And putting it back confirms it.
  assert.equal((await upsertAgenda('example-conf-27', rows)).updated, 1)
  assert.equal((await listAgenda('example-conf-27')).sessions.length, 6)
})

test('another source is not withdrawn by a config sync', async () => {
  const rows = agendaFromConfig(eventOf(cfg([conf()])))
  await upsertAgenda('example-conf-27', { halls: rows.halls, sessions: [{ ...rows.sessions[1], key: 'from-csv' }] }, { source: 'csv' })
  const r = await upsertAgenda('example-conf-27', rows, { source: 'config' })
  assert.deepEqual(r.removed, [])
})

test('a break is never countable', () => {
  const brk = { hall: 'main', start: '11:00', end: '11:30', title: 'Tea', kind: 'break', countable: true }
  const out = agendaFromConfig(eventOf(cfg([conf({ halls: HALLS, sessions: [brk] })])))
  assert.equal(out.sessions[0].countable, false)
  assert.match(out.warnings.join('\n'), /a break is never countable/)
})

test('listAgenda gives sessions in start order with the shape the day logic reads', async () => {
  await upsertAgenda('example-conf-27', agendaFromConfig(eventOf(cfg([conf()]))))
  await upsertAgenda('other-event', agendaFromConfig(eventOf(cfg([conf({ halls: HALLS, sessions: [SESSIONS[1]] })]))))
  const { halls, sessions } = await listAgenda('example-conf-27')
  assert.deepEqual(halls.map((h) => h.key), ['main', 'studio'])
  assert.equal(sessions.length, 6)
  const starts = sessions.map((s) => s.starts_at.getTime())
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b))
  const welcome = sessions[0]
  assert.equal(welcome.key, 'main-20270314-0930')
  assert.equal(welcome.hall_key, 'main')
  assert.equal(welcome.countable, false)
  assert.equal(welcome.kind, 'keynote')
  assert.ok(welcome.ends_at > welcome.starts_at)
  assert.equal((await listAgenda('other-event')).sessions.length, 1)
})

test('setup syncs agendas and reports a line per event', async () => {
  const config = cfg([meetup, conf()])
  assert.deepEqual(await syncAgendas(listEvents(config)), ['example-conf-27: 6 sessions (6 added)'])
  assert.deepEqual(await syncAgendas(listEvents(config)), ['example-conf-27: 6 sessions (6 unchanged)'])
})

test('schema follows the features', async () => {
  const names = async () => (await db()`select table_name from information_schema.tables where table_schema = 'public'`).map((r) => r.table_name)
  const fresh = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await fresh.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await fresh.query(text, vals)).rows
  })
  try {
    const made = await ensureForConfig(cfg([meetup]))
    assert.ok(!made.includes('halls') && !made.includes('sessions'))
    assert.ok(!(await names()).includes('halls'))

    const on = await ensureForConfig(cfg([{ ...meetup, modules: { agenda: true } }]))
    assert.ok(on.includes('halls') && on.includes('sessions'))
    const got = await names()
    assert.ok(got.includes('halls') && got.includes('sessions'))
    // The other conference features have no tables of their own yet.
    for (const t of ['talk_scans', 'speakers', 'crew_links']) assert.ok(!got.includes(t), t)
  } finally {
    await fresh.close?.()
    _setDbForTests(async (strings, ...vals) => {
      const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
      if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
      return (await pg.query(text, vals)).rows
    })
  }
})
