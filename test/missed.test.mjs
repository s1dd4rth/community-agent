// Missed-scan reports: an attendee reports a scan the system missed, an organiser accepts or
// declines each one on its own (CLI, or the crew app's control role). Accepting writes a
// talk_scans row (via 'report'), so it counts as attendance like any other check-in.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { upsertAgenda, listAgenda } from '../lib/agenda.js'
import { passSig } from '../lib/checkin.js'
import { scansFor, liveMap } from '../lib/talks.js'
import { attendance, talksAttended } from '../lib/day.js'
import { createLink, linkToken } from '../lib/crew.js'
import { report, decide, listOpen } from '../lib/missed.js'
import { main } from '../lib/cli/index.js'

const EVENT = 'example-conf-27'
const OFF = 'example-conf-28'
const cfg = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [
    { slug: EVENT, type: 'conference', title: 'Example Conf', start: '2027-03-14' },
    { slug: OFF, type: 'conference', title: 'Other Conf', start: '2027-05-14', modules: { missedScans: false } },
  ],
}
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')

const MIN = 60_000
const ORIGIN = 'https://example.org'
let pg, now, reg, control, hall
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(cfg)
})

const halls = [{ key: 'main', name: 'Main Hall' }]
// m1 is on now; past ended 3 hours ago; old ended 2 days ago; later starts in 3 hours; brk is a break.
async function seed() {
  const s = (key, from, to, extra = {}) => ({ key, hall_key: 'main', title: `Talk ${key}`, starts_at: now + from * MIN, ends_at: now + to * MIN, ...extra })
  await upsertAgenda(EVENT, { halls, sessions: [s('m1', -30, 30), s('past', -240, -180), s('old', -3000, -2940), s('later', 180, 240), s('brk', -10, 10, { kind: 'break' })] })
  await upsertAgenda(OFF, { halls, sessions: [s('o1', -30, 30)] })
}
beforeEach(async () => {
  now = Date.now()
  await pg.exec('delete from missed_scans; delete from crew_log; delete from crew_links; delete from talk_scans; delete from session_live; delete from sessions; delete from halls; delete from registrations')
  await seed()
  reg = (await pg.query(`insert into registrations (email, name, event_slug) values ('asha@example.org', 'Asha Test', $1) returning id`, [EVENT])).rows[0]
  control = await createLink({ eventSlug: EVENT, role: 'control', label: 'Control' })
  hall = await createLink({ eventSlug: EVENT, role: 'hall', scope: 'main', label: 'Main' })
})

const who = () => ({ id: reg.id, event_slug: EVENT })
const item = (id, session, action = 'in', note) => ({ id, session, action, ...(note !== undefined ? { note } : {}) })
const rows = async (sql = 'select * from missed_scans order by id') => (await pg.query(sql)).rows

async function attended() {
  const { sessions } = await listAgenda(EVENT)
  const ms = sessions.map((s) => ({ key: s.key, hall_key: s.hall_key, kind: s.kind, countable: s.countable, starts_at: new Date(s.starts_at).getTime(), ends_at: new Date(s.ends_at).getTime() }))
  const scans = (await scansFor(reg.id, EVENT)).map((s) => ({ session_key: s.session_key, action: s.action, at: s.scanned_at }))
  return talksAttended(attendance(scans, ms, await liveMap(EVENT)), ms)
}

test('an accepted report counts as attendance', async () => {
  const out = await report(who(), [item('report-aaaa0001', 'm1')], { now })
  assert.deepEqual(out.stored, ['report-aaaa0001'])
  assert.equal(out.results[0].note, 'ok')
  assert.deepEqual(await attended(), [], 'a report alone is not attendance')

  const d = await decide('report-aaaa0001', 'accepted', 'cli', { eventSlug: EVENT, now })
  assert.equal(d.decision, 'accepted')
  assert.equal(d.first, true)
  const scan = (await rows('select * from talk_scans'))[0]
  assert.equal(scan.id, 'report-report-aaaa0001')
  assert.equal(scan.via, 'report')
  assert.equal(scan.hall_key, 'main')
  assert.equal(scan.session_key, 'm1')
  assert.equal(new Date(scan.scanned_at).getTime(), now - 30 * MIN, 'an accepted in is stamped at the session start')
  assert.deepEqual(await attended(), ['m1'])
})

test('an accepted out is stamped at the session end', async () => {
  await report(who(), [item('report-aaaa0002', 'past', 'out')], { now })
  await decide('report-aaaa0002', 'accepted', 'cli', { eventSlug: EVENT, now })
  const scan = (await rows('select * from talk_scans'))[0]
  assert.equal(scan.action, 'out')
  assert.equal(new Date(scan.scanned_at).getTime(), now - 180 * MIN)
})

test('declining leaves no scan', async () => {
  await report(who(), [item('report-aaaa0003', 'm1')], { now })
  const d = await decide('report-aaaa0003', 'declined', 'cli', { eventSlug: EVENT, now })
  assert.equal(d.decision, 'declined')
  assert.equal((await rows('select * from talk_scans')).length, 0)
  assert.deepEqual(await attended(), [])
  assert.equal((await rows())[0].decision, 'declined')
})

test('deciding twice keeps the first decision', async () => {
  await report(who(), [item('report-aaaa0004', 'm1')], { now })
  const first = await decide('report-aaaa0004', 'declined', 'cli', { eventSlug: EVENT, now })
  const second = await decide('report-aaaa0004', 'accepted', 'crew:x', { eventSlug: EVENT, now: now + MIN })
  assert.equal(second.first, false)
  assert.equal(second.decision, 'declined')
  assert.equal(second.decided_at, first.decided_at)
  assert.equal((await rows('select * from talk_scans')).length, 0, 'the second decision wrote nothing')
  assert.equal(await decide('report-nothere', 'accepted', 'cli', { eventSlug: EVENT }), null)
  assert.equal(await decide('report-aaaa0004', 'accepted', 'cli', { eventSlug: 'other-event' }), null, 'another event cannot decide it')
  await assert.rejects(() => decide('report-aaaa0004', 'maybe', 'cli', { eventSlug: EVENT }), /accepted or declined/)
})

test('a report for a scan that exists is not stored', async () => {
  await pg.query(`insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via, note) values ('scan-existing1', $1, $2, 'main', 'm1', 'in', now(), 'pass', 'ok')`, [EVENT, reg.id])
  const out = await report(who(), [item('report-aaaa0005', 'm1', 'in'), item('report-aaaa0006', 'm1', 'out')], { now })
  assert.deepEqual(out.stored, ['report-aaaa0005', 'report-aaaa0006'], 'both are acknowledged')
  assert.equal(out.results[0].note, 'already_scanned')
  assert.equal(out.results[1].note, 'ok', 'the out was never scanned')
  assert.deepEqual((await rows()).map((r) => r.id), ['report-aaaa0006'])
})

test('sessions, window, duplicates and notes', async () => {
  const long = '  ' + '😀'.repeat(400) + '  '
  const out = await report(who(), [
    item('report-bbbb0001', 'nope'),
    item('report-bbbb0002', 'brk'),
    item('report-bbbb0003', 'later'),
    item('report-bbbb0004', 'old'),
    item('report-bbbb0005', 'past', 'in', long),
    item('report-bbbb0006', 'past', 'in'),
    item('report-bbbb0007', 'm1', 'sideways'),
    item('report-bbbb0005', 'past', 'in'),
    { id: 'x' },
  ], { now })
  const notes = Object.fromEntries(out.results.map((r) => [r.id, r.note]))
  assert.equal(notes['report-bbbb0001'], 'no_session')
  assert.equal(notes['report-bbbb0002'], 'no_session', 'a break')
  assert.equal(notes['report-bbbb0003'], 'out_of_window', 'starts in 3 hours')
  assert.equal(notes['report-bbbb0004'], 'out_of_window', 'ended 2 days ago')
  assert.equal(notes['report-bbbb0005'], 'ok')
  assert.equal(notes['report-bbbb0006'], 'already_reported')
  assert.equal(notes['report-bbbb0007'], 'malformed')
  assert.equal(out.results.filter((r) => r.id === 'report-bbbb0005').length, 1, 'deduplicated by id')
  assert.ok(out.stored.includes('x'), 'a malformed id is still acknowledged')
  const stored = await rows()
  assert.deepEqual(stored.map((r) => r.id), ['report-bbbb0005'])
  assert.equal(Array.from(stored[0].note).length, 300)
  assert.equal(stored[0].note.startsWith('😀'), true)
  // The window opens 20 minutes before the start.
  const edge = await report(who(), [item('report-cccc0001', 'later')], { now: now + 160 * MIN })
  assert.equal(edge.results[0].note, 'ok')
  // A decided report no longer blocks a new one.
  await decide('report-bbbb0005', 'declined', 'cli', { eventSlug: EVENT, now })
  assert.equal((await report(who(), [item('report-bbbb0008', 'past')], { now })).results[0].note, 'ok')
})

test('another person\'s report id is not touched', async () => {
  await report(who(), [item('report-dddd0001', 'm1')], { now })
  const other = (await pg.query(`insert into registrations (email, name, event_slug) values ('bo@example.org', 'Bo Test', $1) returning id`, [EVENT])).rows[0]
  const out = await report({ id: other.id, event_slug: EVENT }, [item('report-dddd0001', 'm1')], { now })
  assert.equal(out.results[0].note, 'id_taken')
  assert.equal((await rows()).length, 1)
})

// ── the sync route ───────────────────────────────────────────────────────────
const bearer = (r) => `Bearer ${r.id}.${passSig(r.id)}`
const call = (method, path, auth, body) => handle(new Request(ORIGIN + path, {
  method,
  headers: { ...(auth ? { Authorization: auth } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
}))
const asLink = (l) => `Bearer ${linkToken(l.id)}`

test('sync stores a report, echoes its id, and shows it as open', async () => {
  const res = await (await call('POST', '/api/day/sync', bearer(reg), { missed: [item('report-eeee0001', 'm1', 'in', 'door was jammed')] })).json()
  assert.deepEqual(res.stored.missed, ['report-eeee0001'])
  assert.deepEqual(res.reports, [{ id: 'report-eeee0001', session_key: 'm1', action: 'in' }])
  const again = await (await call('POST', '/api/day/sync', bearer(reg), { missed: [item('report-eeee0001', 'm1', 'in')] })).json()
  assert.deepEqual(again.stored.missed, ['report-eeee0001'])
  assert.equal((await rows()).length, 1)
  const day = await (await call('GET', '/api/day', bearer(reg))).json()
  assert.equal(day.event.missedScans, true)
  assert.deepEqual(day.reports.map((r) => r.id), ['report-eeee0001'])
  const bad = await (await call('POST', '/api/day/sync', bearer(reg), { missed: [item('report-eeee0002', 'nope')] })).json()
  assert.deepEqual(bad.stored.missed, ['report-eeee0002'])
  assert.ok(bad.results.some((r) => r.kind === 'missed' && r.id === 'report-eeee0002' && r.note === 'no_session'))
})

test('with the module off, a report is acknowledged and dropped', async () => {
  const offReg = (await pg.query(`insert into registrations (email, name, event_slug) values ('c@example.org', 'Cy Test', $1) returning id`, [OFF])).rows[0]
  const res = await (await call('POST', '/api/day/sync', bearer(offReg), { missed: [item('report-ffff0001', 'o1')] })).json()
  assert.deepEqual(res.stored.missed, ['report-ffff0001'])
  assert.ok(res.results.some((r) => r.id === 'report-ffff0001' && r.note === 'off'))
  assert.equal((await rows()).length, 0)
  const day = await (await call('GET', '/api/day', bearer(offReg))).json()
  assert.equal(day.event.missedScans, false)
})

// ── the crew app's control role ──────────────────────────────────────────────
test('the control role lists and decides; a hall link cannot; the log has no names', async () => {
  await report(who(), [item('report-gggg0001', 'm1', 'in', 'my phone died')], { now })
  assert.equal((await call('GET', '/api/crew/missed', asLink(hall))).status, 403)
  assert.equal((await call('POST', '/api/crew/missed', asLink(hall), { id: 'report-gggg0001', decision: 'accepted' })).status, 403)
  assert.equal((await call('GET', '/api/crew/missed')).status, 401)

  const list = await (await call('GET', '/api/crew/missed', asLink(control))).json()
  assert.equal(list.open, 1)
  assert.equal(list.reported, 1)
  assert.equal(list.reports[0].id, 'report-gggg0001')
  assert.equal(list.reports[0].title, 'Talk m1')
  assert.doesNotMatch(JSON.stringify(list), /Asha|asha@/)

  assert.equal((await call('POST', '/api/crew/missed', asLink(control), { id: 'report-gggg0001', decision: 'perhaps' })).status, 400)
  assert.equal((await call('POST', '/api/crew/missed', asLink(control), { id: 'report-unknown1', decision: 'accepted' })).status, 404)
  const done = await call('POST', '/api/crew/missed', asLink(control), { id: 'report-gggg0001', decision: 'accepted' })
  assert.equal(done.status, 200)
  assert.equal((await done.json()).first, true)
  assert.deepEqual(await attended(), ['m1'])
  const log = (await rows('select action, detail from crew_log'))
  assert.equal(log.length, 1)
  assert.deepEqual(log[0].detail, { missed_id: 'report-gggg0001', decision: 'accepted' })
  // The second press is a no-op and writes no second log line.
  const dup = await (await call('POST', '/api/crew/missed', asLink(control), { id: 'report-gggg0001', decision: 'declined' })).json()
  assert.equal(dup.first, false)
  assert.equal(dup.decision, 'accepted')
  assert.equal((await rows('select * from crew_log')).length, 1)
})

// ── the CLI ──────────────────────────────────────────────────────────────────
async function cli(...argv) {
  const dir = mkdtempSync(join(tmpdir(), 'community-missed-'))
  const saved = process.env.DATABASE_URL
  delete process.env.DATABASE_URL
  try {
    const out = []; const err = []
    const code = await main(argv, { cwd: dir, out: (l) => out.push(l), err: (l) => err.push(l) })
    return { code, out: out.join('\n'), err: err.join('\n') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
    if (saved !== undefined) process.env.DATABASE_URL = saved
  }
}

test('the CLI prints open of reported, never names, and decides one at a time', async () => {
  await report(who(), [item('report-hhhh0001', 'm1', 'in', 'door was jammed'), item('report-hhhh0002', 'past', 'out')], { now })
  await decide('report-hhhh0002', 'declined', 'cli', { eventSlug: EVENT, now })
  await report(who(), [item('report-hhhh0003', 'past', 'in')], { now })
  const list = await cli('missed', '--event', EVENT)
  assert.equal(list.code, 0, list.err)
  assert.match(list.out, /2 open of 3 reported/)
  assert.match(list.out, /report-hhhh0001\s+Talk m1\s+Main Hall\s+in\s+.*door was jammed/)
  assert.doesNotMatch(list.out, /report-hhhh0002/, 'a decided report is not open')
  assert.doesNotMatch(list.out, /Asha|asha@|example\.org/)

  const ok = await cli('missed', '--event', EVENT, '--accept', 'report-hhhh0001')
  assert.equal(ok.code, 0, ok.err)
  assert.match(ok.out, /accepted report-hhhh0001/)
  assert.deepEqual(await attended(), ['m1'])
  const again = await cli('missed', '--event', EVENT, '--decline', 'report-hhhh0001')
  assert.equal(again.code, 0)
  assert.match(again.out, /already decided: accepted on /)
  assert.match((await cli('missed', '--event', EVENT)).out, /1 open of 3 reported/)
  assert.equal((await cli('missed', '--event', EVENT, '--accept', 'report-nope0001')).code, 1)
  assert.equal((await cli('missed', '--event', EVENT, '--accept', 'a', '--decline', 'b')).code, 2)
  assert.equal((await cli('missed')).code, 2)
  assert.equal((await cli('missed', '--event', OFF)).code, 1, 'the feature is off for that event')
})

test('--accept-all is refused', async () => {
  await report(who(), [item('report-iiii0001', 'm1')], { now })
  const res = await cli('missed', '--event', EVENT, '--accept-all')
  assert.equal(res.code, 2)
  assert.match(res.err, /--accept-all is not offered/)
  assert.match(res.err, /one at a time/)
  assert.equal((await rows('select * from talk_scans')).length, 0)
  assert.equal((await rows())[0].decision, null)
})

test('listOpen counts every report against its denominator', async () => {
  await report(who(), [item('report-jjjj0001', 'm1'), item('report-jjjj0002', 'past')], { now })
  await decide('report-jjjj0001', 'accepted', 'cli', { eventSlug: EVENT, now })
  const l = await listOpen(EVENT)
  assert.equal(l.open, 1)
  assert.equal(l.reported, 2)
  assert.deepEqual(Object.keys(l.reports[0]).sort(), ['action', 'hall', 'id', 'note', 'reported_at', 'session_key', 'title'])
})

// ── atomic acceptance ────────────────────────────────────────────────────────
test('two decides at once: one is first, one scan row', async () => {
  await report(who(), [item('report-kkkk0001', 'm1')], { now })
  const [a, b] = await Promise.all([1, 2].map(() => decide('report-kkkk0001', 'accepted', 'cli', { eventSlug: EVENT, now })))
  assert.deepEqual([a.first, b.first].sort(), [false, true])
  assert.equal((await rows('select * from talk_scans')).length, 1)
})

test('accept and decline at once: one wins, a scan only if accept won', async () => {
  await report(who(), [item('report-kkkk0002', 'm1')], { now })
  const [a, d] = await Promise.all([
    decide('report-kkkk0002', 'accepted', 'cli', { eventSlug: EVENT, now }),
    decide('report-kkkk0002', 'declined', 'cli', { eventSlug: EVENT, now }),
  ])
  assert.equal(a.decision, d.decision)
  assert.equal([a, d].filter((x) => x.first).length, 1)
  assert.equal((await rows('select * from talk_scans')).length, a.decision === 'accepted' ? 1 : 0)
})

test('a scan that arrives after the report leaves one in row when the report is accepted', async () => {
  await report(who(), [item('report-kkkk0003', 'm1')], { now })
  await pg.query(`insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via, note) values ('scan-late0001', $1, $2, 'main', 'm1', 'in', now(), 'pass', 'ok')`, [EVENT, reg.id])
  const d = await decide('report-kkkk0003', 'accepted', 'cli', { eventSlug: EVENT, now })
  assert.equal(d.first, true)
  assert.equal((await rows(`select * from talk_scans where action = 'in'`)).length, 1)
})

test('an accepted decision whose scan was lost gets it back on the next decide', async () => {
  await report(who(), [item('report-kkkk0004', 'm1')], { now })
  await decide('report-kkkk0004', 'accepted', 'cli', { eventSlug: EVENT, now })
  await pg.exec('delete from talk_scans')
  const again = await decide('report-kkkk0004', 'declined', 'cli', { eventSlug: EVENT, now })
  assert.equal(again.first, false)
  assert.equal(again.decision, 'accepted')
  assert.equal((await rows('select * from talk_scans')).length, 1)
})

test('accepting a report whose session is gone is refused and the report stays open', async () => {
  await report(who(), [item('report-kkkk0005', 'm1')], { now })
  await pg.exec(`delete from sessions where key = 'm1'`)
  await assert.rejects(() => decide('report-kkkk0005', 'accepted', 'cli', { eventSlug: EVENT, now }), /no_session/)
  const r = (await rows())[0]
  assert.equal(r.decided_at, null)
  assert.equal((await rows('select * from talk_scans')).length, 0)
  const res = await call('POST', '/api/crew/missed', asLink(control), { id: 'report-kkkk0005', decision: 'accepted' })
  assert.equal(res.status, 409)
  assert.equal((await decide('report-kkkk0005', 'declined', 'cli', { eventSlug: EVENT, now })).first, true, 'declining still works')
})

test('a revoked control link is 401 on both missed routes', async () => {
  await pg.query('update crew_links set revoked_at = now() where id = $1', [control.id])
  assert.equal((await call('GET', '/api/crew/missed', asLink(control))).status, 401)
  assert.equal((await call('POST', '/api/crew/missed', asLink(control), { id: 'x', decision: 'accepted' })).status, 401)
})
