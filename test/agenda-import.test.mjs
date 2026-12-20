// `community-agent agenda import`: config, CSV and Sessionize become halls,
// sessions, speakers and links, with a dry run that writes nothing.
import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { listSpeakers, linkSpeakers } from '../lib/speakers.js'
import { listEvents } from '../lib/events.js'
import { syncAgendas } from '../lib/agenda.js'
import { parseSessionize, applyAgenda } from '../lib/agenda-import.js'
import { main } from '../lib/cli/index.js'

const fixture = (name) => fileURLToPath(new URL(`./fixtures/agenda/${name}`, import.meta.url))
const CONFIG = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [
    { slug: 'example-conf-27', type: 'conference', title: 'Example Conf', start: '2027-03-14' },
    { slug: 'small-meetup', type: 'meetup', title: 'Small Meetup', start: '2027-03-20', modules: { agenda: true },
      agenda: { halls: [{ key: 'room', name: 'The Room' }], speakers: [{ key: 'asha', name: 'Asha Rao' }], sessions: [{ hall: 'room', start: '18:00', end: '18:30', title: 'Lightning', speakers: ['asha'] }] } },
  ],
}

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(CONFIG)
})

let dir
let saved
beforeEach(async () => {
  saved = { json: process.env.COMMUNITY_CONFIG_JSON, db: process.env.DATABASE_URL }
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(CONFIG)
  delete process.env.DATABASE_URL
  await pg.exec('delete from session_speakers; delete from speakers; delete from sessions; delete from halls')
  dir = mkdtempSync(join(tmpdir(), 'community-agenda-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  for (const [k, v] of [['COMMUNITY_CONFIG_JSON', saved.json], ['DATABASE_URL', saved.db]]) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

const io = () => { const lines = []; const errors = []; return { cwd: dir, lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
const importCmd = async (from, file, ...extra) => {
  const t = io()
  const code = await main(['agenda', 'import', '--event', 'example-conf-27', '--from', from, ...(file ? ['--file', file] : []), ...extra], t)
  return { code, text: t.lines.join('\n'), errors: t.errors.join('\n') }
}
const count = async (table) => (await pg.query(`select count(*)::int n from ${table}`)).rows[0].n
const sz = fixture('sessionize-all.json')

test('sessionize import makes one speaker for two sessions', async () => {
  const r = await importCmd('sessionize', sz, '--commit')
  assert.equal(r.code, 0, r.errors)
  assert.equal(await count('sessions'), 6)
  assert.equal(await count('speakers'), 3)
  const meera = (await pg.query(`select session_key from session_speakers where speaker_key = 'sz-aaaa1111-0000-4000-8000-000000000001' order by 1`)).rows
  assert.deepEqual(meera.map((x) => x.session_key), ['sz-101', 'sz-103'])
  assert.equal((await pg.query(`select count(*)::int n from speakers where name = 'Meera Iyer'`)).rows[0].n, 1)
  // Wall clock in the event's zone: 09:30 in Kolkata is 04:00Z. A service session is a break.
  const rows = (await pg.query(`select key, starts_at, kind, countable, source, external_id from sessions order by key`)).rows
  assert.equal(new Date(rows[0].starts_at).toISOString(), '2027-03-14T04:00:00.000Z')
  assert.deepEqual(rows.filter((s) => s.kind === 'break').map((s) => [s.key, s.countable]), [['sz-104', false]])
  assert.ok(rows.every((s) => s.source === 'sessionize'))
  const listed = await listSpeakers('example-conf-27')
  assert.deepEqual(listed.find((s) => s.name === 'Meera Iyer').sessions, ['sz-101', 'sz-103'])
  assert.match(r.text, /1 unscheduled sessions skipped/)
})

test('a co-presented session links both speakers', async () => {
  await importCmd('sessionize', sz, '--commit')
  const panel = (await pg.query(`select speaker_key from session_speakers where session_key = 'sz-105' order by 1`)).rows
  assert.deepEqual(panel.map((x) => x.speaker_key), ['sz-aaaa1111-0000-4000-8000-000000000002', 'sz-aaaa1111-0000-4000-8000-000000000003'])
  assert.equal(await count('session_speakers'), 6)
})

test('a renamed room keeps its key', async () => {
  await importCmd('sessionize', sz, '--commit')
  const before = (await pg.query(`select key, hall_key from sessions order by key`)).rows
  const renamed = JSON.parse(readFileSync(sz, 'utf8'))
  renamed.rooms[0].name = 'Auditorium'
  renamed.sessions[1].title = 'Shipping a small API, retitled'
  writeFileSync(join(dir, 'renamed.json'), JSON.stringify(renamed))
  const r = await importCmd('sessionize', join(dir, 'renamed.json'), '--commit')
  assert.match(r.text, /halls: added 0 halls, updated 1/)
  assert.match(r.text, /sessions: added 0 sessions, updated 1/)
  assert.deepEqual((await pg.query(`select key, hall_key from sessions order by key`)).rows, before)
  assert.equal((await pg.query(`select name from halls where key = 'room-11'`)).rows[0].name, 'Auditorium')
  assert.equal(await count('halls'), 2)
  assert.equal(await count('speakers'), 3)
  assert.equal(await count('session_speakers'), 6)
})

test('the dry run writes nothing', async () => {
  const r = await importCmd('sessionize', sz)
  assert.equal(r.code, 0, r.errors)
  assert.match(r.text, /would add 6 sessions/)
  assert.match(r.text, /would add 3 speakers/)
  assert.match(r.text, /Nothing was written/)
  for (const t of ['halls', 'sessions', 'speakers', 'session_speakers']) assert.equal(await count(t), 0, t)
  // And a dry run after a real one still writes nothing, and counts the change.
  await importCmd('sessionize', sz, '--commit')
  const again = await importCmd('sessionize', sz)
  assert.match(again.text, /sessions: would add 0 sessions, update 0, 6 unchanged/)
})

test('a session dropped from a later Sessionize export is withdrawn, not deleted', async () => {
  await importCmd('sessionize', sz, '--commit')
  const fewer = JSON.parse(readFileSync(sz, 'utf8'))
  fewer.sessions = fewer.sessions.filter((s) => s.id !== 106)
  writeFileSync(join(dir, 'fewer.json'), JSON.stringify(fewer))
  const r = await importCmd('sessionize', join(dir, 'fewer.json'), '--commit')
  assert.match(r.text, /withdrew 1 \(sz-106\)/)
  assert.equal((await pg.query(`select status from sessions where key = 'sz-106'`)).rows[0].status, 'withdrawn')
})

test('CSV with BOM, CRLF and "Hall A" vs "hall a" makes one hall', async () => {
  const r = await importCmd('csv', fixture('agenda.csv'), '--commit')
  assert.equal(r.code, 0, r.errors)
  const halls = (await pg.query(`select key, name from halls order by key`)).rows
  assert.deepEqual(halls, [{ key: 'hall-a', name: 'Hall A' }, { key: 'hall-b', name: 'Hall B' }])
  const keys = (await pg.query(`select key, starts_at, source from sessions order by key`)).rows
  assert.deepEqual(keys.map((k) => k.key), ['hall-a-20270314-0930', 'hall-a-20270314-1030', 'hall-a-20270314-1115', 'hall-b-20270314-1030', 'hall-b-20270314-1400'])
  assert.ok(keys.every((k) => k.source === 'csv'))
  // The row with end before start is reported and skipped.
  assert.match(r.text, /row 5: end 11:00 is not after start 12:00/)
  assert.match(r.text, /1 of 6 rows invalid/)
})

test('CSV speakers: a name is a slug, the same name is one person, a slug collision gets -2 and a warning', async () => {
  const r = await importCmd('csv', fixture('agenda.csv'), '--commit')
  const speakers = (await pg.query(`select key, name, email from speakers order by key`)).rows
  assert.deepEqual(speakers.map((s) => s.key), ['asha-rao', 'ben-cole', 'dev-menon', 'priya-r', 'priya-r-2'])
  assert.equal(speakers.find((s) => s.key === 'asha-rao').email, 'asha@example.org')
  assert.equal(speakers.find((s) => s.key === 'ben-cole').email, 'ben@example.org')
  const two = (await pg.query(`select speaker_key from session_speakers where session_key = 'hall-b-20270314-1400' order by 1`)).rows
  assert.deepEqual(two.map((x) => x.speaker_key), ['priya-r', 'priya-r-2'])
  assert.match(r.text, /warning: row 6: "Priya-R" has the same key as another speaker, so it is stored as priya-r-2/)
})

test('an email that fails checkEmail is reported, not imported', async () => {
  const r = await importCmd('csv', fixture('agenda.csv'), '--commit')
  assert.match(r.text, /warning: row 4: x@gmail\.con for Dev Menon looks mistyped \(did you mean x@gmail\.com\?\)/)
  const dev = (await pg.query(`select email from speakers where key = 'dev-menon'`)).rows[0]
  assert.equal(dev.email, null)
})

test('with speakers off, nothing about speakers is stored and the output says so', async () => {
  const t = io()
  const code = await main(['agenda', 'import', '--event', 'small-meetup', '--from', 'config', '--commit'], t)
  assert.equal(code, 0, t.errors.join('\n'))
  assert.match(t.lines.join('\n'), /speakers: not stored \(speakers is off\)/)
  assert.equal(await count('sessions'), 1)
  assert.equal(await count('speakers'), 0)
  assert.equal(await count('session_speakers'), 0)
})

const WITH_SPEAKERS = () => ({ ...CONFIG, events: [{ ...CONFIG.events[0], agenda: {
  halls: [{ key: 'main', name: 'Main Hall' }],
  speakers: [{ key: 'asha', name: 'Asha Rao', email: 'asha@example.org', tagline: 'Maintainer' }, { key: 'ben', name: 'Ben Cole' }],
  sessions: [{ hall: 'main', start: '10:00', end: '10:45', title: 'Talk', speakers: ['asha', 'ben'] }],
} }] })

test('config import stores its speakers and links, and is a dry run by default', async () => {
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(WITH_SPEAKERS())
  const dry = await importCmd('config')
  assert.match(dry.text, /would add 1 sessions/)
  assert.match(dry.text, /would add 2 speakers/)
  assert.equal(await count('sessions'), 0)
  const r = await importCmd('config', null, '--commit')
  assert.equal(r.code, 0, r.errors)
  assert.equal(await count('session_speakers'), 2)
  const asha = (await pg.query(`select email, source, status from speakers where key = 'asha'`)).rows[0]
  assert.deepEqual(asha, { email: 'asha@example.org', source: 'config', status: 'confirmed' })
})

test('running setup twice leaves config speakers confirmed', async () => {
  const config = WITH_SPEAKERS()
  const events = listEvents(config)
  await syncAgendas(events)
  await syncAgendas(events)
  assert.deepEqual((await pg.query(`select status from speakers order by key`)).rows.map((x) => x.status), ['confirmed', 'confirmed'])
  assert.equal(await count('session_speakers'), 2)
  // Dropping one from the config withdraws it; the other stays.
  config.events[0].agenda.speakers = [config.events[0].agenda.speakers[0]]
  config.events[0].agenda.sessions[0].speakers = ['asha']
  await syncAgendas(listEvents(config))
  assert.deepEqual((await pg.query(`select key, status from speakers order by key`)).rows,
    [{ key: 'asha', status: 'confirmed' }, { key: 'ben', status: 'withdrawn' }])
  assert.deepEqual((await listSpeakers('example-conf-27')).map((x) => x.key), ['asha'])
})

test('linkSpeakers removes a co-presenter who was dropped, and listSpeakers ignores withdrawn sessions', async () => {
  await importCmd('sessionize', sz, '--commit')
  await linkSpeakers('example-conf-27', 'sz-105', ['sz-aaaa1111-0000-4000-8000-000000000002'])
  assert.deepEqual((await pg.query(`select speaker_key from session_speakers where session_key = 'sz-105'`)).rows.map((x) => x.speaker_key),
    ['sz-aaaa1111-0000-4000-8000-000000000002'])
  await linkSpeakers('example-conf-27', 'sz-105', ['sz-aaaa1111-0000-4000-8000-000000000002', 'sz-aaaa1111-0000-4000-8000-000000000003'])
  const fewer = JSON.parse(readFileSync(sz, 'utf8'))
  fewer.sessions = fewer.sessions.filter((x) => x.id !== 106)
  writeFileSync(join(dir, 'fewer.json'), JSON.stringify(fewer))
  await importCmd('sessionize', join(dir, 'fewer.json'), '--commit')
  const lena = (await listSpeakers('example-conf-27')).find((x) => x.name === 'Lena Park')
  // Lena is still on the confirmed panel; her workshop was withdrawn, so it is not listed.
  assert.deepEqual(lena.sessions, ['sz-105'])
})

test('a speaker dropped from a re-import is withdrawn, and a changed field counts as updated', async () => {
  await importCmd('sessionize', sz, '--commit')
  const next = JSON.parse(readFileSync(sz, 'utf8'))
  next.speakers = next.speakers.filter((x) => !x.id.endsWith('3'))
  next.speakers[0].tagLine = 'Staff engineer'
  next.sessions = next.sessions.map((x) => ({ ...x, speakers: x.speakers.filter((id) => !id.endsWith('3')) }))
  writeFileSync(join(dir, 'next.json'), JSON.stringify(next))
  const r = await importCmd('sessionize', join(dir, 'next.json'), '--commit')
  assert.match(r.text, /speakers: added 0 speakers, updated 1, 1 unchanged, withdrew 1 \(sz-aaaa1111-0000-4000-8000-000000000003\)/)
  assert.equal((await pg.query(`select status from speakers where name = 'Lena Park'`)).rows[0].status, 'withdrawn')
  assert.equal((await listSpeakers('example-conf-27')).length, 2)
})

test('a Sessionize speaker with no name is skipped with a warning, and nothing is half written', async () => {
  const odd = JSON.parse(readFileSync(sz, 'utf8'))
  odd.speakers[2] = { id: odd.speakers[2].id, firstName: '', lastName: '', fullName: '' }
  writeFileSync(join(dir, 'odd.json'), JSON.stringify(odd))
  const r = await importCmd('sessionize', join(dir, 'odd.json'), '--commit')
  assert.equal(r.code, 0, r.errors)
  assert.match(r.text, /warning: speaker aaaa1111-0000-4000-8000-000000000003 has no name/)
  assert.equal(await count('speakers'), 2)
  assert.equal(await count('session_speakers'), 4)
  // Malformed rows handed straight to the writer fail before any write.
  await pg.exec('delete from session_speakers; delete from speakers; delete from sessions; delete from halls')
  const parsed = parseSessionize(readFileSync(sz, 'utf8'), { timezone: 'Asia/Kolkata' })
  parsed.speakers[0].name = ''
  await assert.rejects(applyAgenda('example-conf-27', parsed, { source: 'sessionize', speakers: true }), /The agenda was not written/)
  assert.equal(await count('halls'), 0)
  assert.equal(await count('sessions'), 0)
})

test('the CSV dry run lists the rows it would write and the ones it would skip', async () => {
  const r = await importCmd('csv', fixture('agenda.csv'))
  assert.equal(r.code, 0, r.errors)
  assert.match(r.text, /Dry run for example-conf-27: 6 rows read from csv\. Nothing was written\./)
  assert.match(r.text, /halls: would add 2 halls, update 0, 0 unchanged/)
  assert.match(r.text, /sessions: would add 5 sessions, update 0, 0 unchanged, would withdraw 0/)
  assert.match(r.text, /speakers: would add 5 speakers/)
  assert.match(r.text, /speaker links: 6 linked across 5 sessions/)
  assert.match(r.text, /row 5: end 11:00 is not after start 12:00/)
  assert.match(r.text, /Row numbers count data rows from 1/)
  assert.match(r.text, /Run again with --commit/)
  assert.equal(await count('sessions'), 0)
})

test('an impossible date is invalid', async () => {
  writeFileSync(join(dir, 'd.csv'), 'hall,date,start,end,title\nHall A,2027-02-30,09:00,09:30,Ghost\n')
  const r = await importCmd('csv', join(dir, 'd.csv'))
  assert.match(r.text, /row 1: date "2027-02-30" is not like 2027-04-17/)
})

test('a month 13 or day 0 skips that row, and the rest still import', async () => {
  writeFileSync(join(dir, 'm.csv'), 'hall,date,start,end,title\nHall A,2027-13-01,09:00,09:30,Bad month\nHall A,2027-03-14,09:00,09:30,Fine\nHall A,2027-00-10,10:00,10:30,Bad zero\nHall A,2027-02-30,11:00,11:30,Bad day\n')
  const r = await importCmd('csv', join(dir, 'm.csv'), '--commit')
  assert.equal(r.code, 0, r.errors)
  assert.match(r.text, /row 1: date "2027-13-01"/)
  assert.match(r.text, /row 3: date "2027-00-10"/)
  assert.match(r.text, /row 4: date "2027-02-30"/)
  assert.equal(await count('sessions'), 1)
})

test('without the tables the command says to run setup', async () => {
  await pg.exec('alter table halls rename to halls_x')
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(WITH_SPEAKERS())
  try {
    const r = await importCmd('config', null)
    assert.equal(r.code, 1)
    assert.match(r.errors, /no halls table yet\. Run `npm run setup` first/)
  } finally { await pg.exec('alter table halls_x rename to halls') }
})

test('bad flags and a missing file are one readable line', async () => {
  const a = await importCmd('csv')
  assert.equal(a.code, 2)
  assert.match(a.errors, /--file is required with --from csv/)
  const b = await importCmd('csv', join(dir, 'nope.csv'))
  assert.equal(b.code, 1)
  assert.match(b.errors, /No file at/)
  const c = await importCmd('ical', 'x')
  assert.equal(c.code, 2)
})

test('a speaker email typo is caught by the built-in check when no emailDomains is set', async () => {
  writeFileSync(join(dir, 'typo.csv'), 'hall,date,start,end,title,speakers,speaker emails\nHall A,2027-03-14,09:00,09:30,Typo talk,Zed Park,zed@gmail.con\n')
  const r = await importCmd('csv', join(dir, 'typo.csv'))
  assert.match(r.text, /zed@gmail\.con .*looks mistyped \(did you mean zed@gmail\.com\?\)/)
})
