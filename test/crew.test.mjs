// The crew app's server side: links, scoping, Start/End, the fallback scan and its mode warning,
// the control role's halls-to-check, counts with their denominator, the log, and the CLI.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { upsertAgenda } from '../lib/agenda.js'
import { passSig, passUrl } from '../lib/checkin.js'
import { hallCode } from '../lib/talks.js'
import { createLink, linkToken, revokeLink } from '../lib/crew.js'
import { modeBand } from '../src/lib/crewMode.js'
import { main } from '../lib/cli/index.js'

const EVENT = 'example-conf-27'
const OTHER = 'example-conf-28'
const cfg = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [
    { slug: EVENT, type: 'conference', title: 'Example Conf', start: '2027-03-14' },
    { slug: OTHER, type: 'conference', title: 'Other Conf', start: '2027-05-14' },
    { slug: 'quiet-conf-27', type: 'conference', title: 'Quiet Conf', start: '2027-06-14', modules: { talkCheckin: false, ratings: false, missedScans: false } },
  ],
}
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')

const MIN = 60_000
const ORIGIN = 'https://example.org'
let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(cfg)
})

const halls = [{ key: 'main', name: 'Main Hall' }, { key: 'lab', name: 'Lab' }]
// Sessions are placed around the real clock: the routes read it.
let now
async function agenda(sessions) {
  await upsertAgenda(EVENT, { halls, sessions: sessions.map(([key, hall_key, from, to]) => ({ key, hall_key, title: `Talk ${key}`, starts_at: now + from * MIN, ends_at: now + to * MIN })) })
}
let reg, hallA, hallB, control
beforeEach(async () => {
  now = Date.now()
  await pg.exec('delete from crew_log; delete from crew_links; delete from talk_scans; delete from session_live; delete from sessions; delete from halls; delete from registrations')
  reg = (await pg.query(`insert into registrations (email, name, event_slug) values ('a@example.org', 'Asha Test', $1) returning id`, [EVENT])).rows[0]
  await pg.query(`insert into registrations (email, name, event_slug, status) values ('b@example.org', 'Bo Test', $1, 'cancelled')`, [EVENT])
  hallA = await createLink({ eventSlug: EVENT, role: 'hall', scope: 'main', label: 'Main manager' })
  hallB = await createLink({ eventSlug: EVENT, role: 'hall', scope: 'lab', label: 'Lab manager' })
  control = await createLink({ eventSlug: EVENT, role: 'control', label: 'Control' })
})

const call = (method, path, link, body) => handle(new Request(ORIGIN + path, {
  method,
  headers: { ...(link ? { Authorization: `Bearer ${typeof link === 'string' ? link : linkToken(link.id)}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
}))
const passOf = (r) => passUrl(ORIGIN, r.id)

test('a hall link cannot start another hall\'s session', async () => {
  await agenda([['m1', 'main', -5, 40], ['l1', 'lab', -5, 40]])
  const res = await call('POST', '/api/crew/live', hallA, { session: 'l1', action: 'start' })
  assert.equal(res.status, 403)
  assert.equal((await pg.query('select count(*)::int as n from session_live')).rows[0].n, 0)
  const ok = await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'start' })
  assert.equal(ok.status, 200)
  assert.ok((await ok.json()).live.started_at)
})

test('the control role can read but not start, end or scan', async () => {
  await agenda([['m1', 'main', -5, 40]])
  assert.equal((await call('GET', '/api/crew', control)).status, 200)
  assert.equal((await call('POST', '/api/crew/live', control, { session: 'm1', action: 'start' })).status, 403)
  assert.equal((await call('POST', '/api/crew/scan', control, { pass: passOf(reg), action: 'in', id: 'scan-000001' })).status, 403)
  assert.equal((await call('GET', '/api/crew/check', hallA)).status, 403)
})

test('a revoked link is 401', async () => {
  assert.equal((await call('GET', '/api/crew', hallA)).status, 200)
  assert.equal(await revokeLink(hallA.id), true)
  assert.equal((await call('GET', '/api/crew', hallA)).status, 401)
  assert.equal((await call('GET', '/api/crew', `${hallB.id}.0000000000000000`)).status, 401)
  assert.equal((await call('GET', '/api/crew', null)).status, 401)
})

test('crew OUT before the talk starts warns and still records', async () => {
  await agenda([['m1', 'main', -2, 40]])
  const res = await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'out', id: 'scan-000001' })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.warning, 'This talk has not started. Did you mean IN?')
  const rows = (await pg.query('select action, via, hall_key from talk_scans')).rows
  assert.deepEqual(rows, [{ action: 'out', via: 'crew', hall_key: 'main' }])
  // Started: no warning. Pass given as the bare r.s works too.
  await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'start' })
  const again = await (await call('POST', '/api/crew/scan', hallA, { pass: `${reg.id}.${passSig(reg.id)}`, action: 'out', id: 'scan-000002' })).json()
  assert.equal(again.warning, null)
})

test('crew IN long after the talk ended warns and still records', async () => {
  await agenda([['m1', 'main', -70, -25]])
  const body = await (await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001' })).json()
  assert.match(body.warning, /^This talk ended 25 minutes ago\. Did you mean OUT\?$/)
  assert.equal((await pg.query('select count(*)::int as n from talk_scans')).rows[0].n, 1)
})

test('a crew scan is stored in its own hall whatever code an item carries, and a retry stores once', async () => {
  await agenda([['m1', 'main', -5, 40], ['l1', 'lab', -5, 40]])
  const labCode = hallCode(EVENT, 'lab', 'in')
  const res = await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001', code: labCode })
  assert.equal(res.status, 200)
  await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001' })
  const rows = (await pg.query('select hall_key, session_key from talk_scans')).rows
  assert.deepEqual(rows, [{ hall_key: 'main', session_key: 'm1' }])
  assert.equal((await pg.query(`select count(*)::int as n from crew_log where action = 'scan'`)).rows[0].n, 1)
})

test('a pass from another event is 404, a bad signature 400', async () => {
  await agenda([['m1', 'main', -5, 40]])
  const foreign = (await pg.query(`insert into registrations (email, name, event_slug) values ('c@example.org', 'Cy Test', $1) returning id`, [OTHER])).rows[0]
  const wrong = await call('POST', '/api/crew/scan', hallA, { pass: passOf(foreign), action: 'in', id: 'scan-000001' })
  assert.equal(wrong.status, 404)
  assert.equal((await wrong.json()).error, 'pass_not_found')
  assert.equal((await call('POST', '/api/crew/scan', hallA, { pass: `${reg.id}.deadbeefdeadbeef`, action: 'in', id: 'scan-000002' })).status, 400)
})

test('a scan with no session in the hall is still recorded', async () => {
  await agenda([['l1', 'lab', -5, 40]])
  const res = await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).note, 'no_session')
  assert.equal((await pg.query('select count(*)::int as n from talk_scans')).rows[0].n, 1)
})

test('every crew write is logged, with keys and ids only', async () => {
  await agenda([['m1', 'main', -5, 40]])
  await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'start' })
  await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001' })
  await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'end' })
  const log = (await pg.query('select link_id, action, detail from crew_log order by id')).rows
  assert.deepEqual(log.map((l) => l.action), ['start', 'scan', 'end'])
  assert.ok(log.every((l) => l.link_id === hallA.id))
  assert.deepEqual(log[1].detail, { session: 'm1', action: 'in', registration_id: Number(reg.id), scan: 'scan-000001' })
  assert.doesNotMatch(JSON.stringify(log), /Asha|example\.org/)
})

test('control sees a hall whose talk is 6 minutes late to start', async () => {
  await agenda([['m1', 'main', -6, 40], ['l1', 'lab', -1, 40]])
  const body = await (await call('GET', '/api/crew/check', control)).json()
  assert.equal(body.halls.length, 1)
  assert.equal(body.halls[0].hall.key, 'main')
  assert.equal(body.halls[0].reason, 'not-started')
  assert.equal(body.halls[0].minutes, 6)
})

test('counts carry the registered denominator', async () => {
  await agenda([['m1', 'main', -5, 40], ['l1', 'lab', -5, 40]])
  await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001' })
  await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000002' })
  const hall = await (await call('GET', '/api/crew', hallA)).json()
  assert.deepEqual(hall.counts, { m1: { in: 1, out: 0, registered: 1 } })
  assert.deepEqual(hall.sessions.map((s) => s.key), ['m1'])
  assert.equal(hall.current, 'm1')
  const all = await (await call('GET', '/api/crew', control)).json()
  assert.deepEqual(Object.keys(all.counts).sort(), ['l1', 'm1'])
  assert.equal(all.counts.l1.registered, 1)
  assert.equal(all.role, 'control')
})

test('the hall session is the live one, else the next, else the last', async () => {
  await agenda([['m1', 'main', -60, -20], ['m2', 'main', 10, 50]])
  assert.equal((await (await call('GET', '/api/crew', hallA)).json()).current, 'm2')
  await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'start' })
  assert.equal((await (await call('GET', '/api/crew', hallA)).json()).current, 'm1')
  await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'end' })
  await agenda([['m1', 'main', -60, -20], ['m2', 'main', -15, -5]])
  await call('POST', '/api/crew/live', hallA, { session: 'm2', action: 'start' })
  await call('POST', '/api/crew/live', hallA, { session: 'm2', action: 'end' })
  assert.equal((await (await call('GET', '/api/crew', hallA)).json()).current, 'm2')
})

test('the scan reply names the attendee and never an email', async () => {
  await agenda([['m1', 'main', -5, 40]])
  const text = await (await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001' })).text()
  assert.equal(JSON.parse(text).name, 'Asha Test')
  assert.doesNotMatch(text, /@/)
})

test('a retry with the same id stores once and answers the same', async () => {
  await agenda([['m1', 'main', -5, 40]])
  const body = { pass: passOf(reg), action: 'in', id: 'scan-000001' }
  const a = await (await call('POST', '/api/crew/scan', hallA, body)).json()
  const b = await (await call('POST', '/api/crew/scan', hallA, body)).json()
  assert.equal(a.session_key, b.session_key)
  assert.equal((await pg.query('select count(*)::int as n from talk_scans')).rows[0].n, 1)
})

test('the warning follows where the scan was stored: OUT in the gap after a talk is fine, OUT before the first warns', async () => {
  await agenda([['m1', 'main', -50, -5], ['m2', 'main', 40, 80]])
  await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'start' })
  await call('POST', '/api/crew/live', hallA, { session: 'm1', action: 'end' })
  const gap = await (await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'out', id: 'scan-000001' })).json()
  assert.equal(gap.session_key, 'm1')
  assert.equal(gap.warning, null)
  await pg.exec('delete from talk_scans; delete from session_live; delete from sessions')
  await agenda([['m1', 'main', 5, 45]])
  const early = await (await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'out', id: 'scan-000002' })).json()
  assert.equal(early.warning, 'This talk has not started. Did you mean IN?')
})

test('a pass whose registration is not confirmed is 404', async () => {
  await agenda([['m1', 'main', -5, 40]])
  const cancelled = (await pg.query(`select id from registrations where status = 'cancelled'`)).rows[0]
  const res = await call('POST', '/api/crew/scan', hallA, { pass: passOf(cancelled), action: 'in', id: 'scan-000001' })
  assert.equal(res.status, 404)
  assert.equal((await res.json()).error, 'pass_not_found')
})

test('a hall link sees only its own hall\'s live stamps', async () => {
  await agenda([['m1', 'main', -5, 40], ['l1', 'lab', -5, 40]])
  await call('POST', '/api/crew/live', hallB, { session: 'l1', action: 'start' })
  assert.deepEqual(Object.keys((await (await call('GET', '/api/crew', hallA)).json()).live), [])
  assert.deepEqual(Object.keys((await (await call('GET', '/api/crew', control)).json()).live), ['l1'])
})

test('the crew app defaults to IN', () => {
  assert.equal(modeBand(undefined).mode, 'in')
  assert.equal(modeBand('in').label, 'IN')
  assert.equal(modeBand('out').label, 'OUT')
  assert.notEqual(modeBand('in').colour, modeBand('out').colour)
})

// ── the CLI ──────────────────────────────────────────────────────────────────
test('crew add prints the link once; list hides it unless asked; revoke ends it', async () => {
  await agenda([['m1', 'main', -5, 40]])
  const dir = mkdtempSync(join(tmpdir(), 'community-crew-'))
  const saved = process.env.DATABASE_URL
  delete process.env.DATABASE_URL
  try {
    const run = async (...argv) => {
      const out = []; const err = []
      const code = await main(argv, { cwd: dir, out: (l) => out.push(l), err: (l) => err.push(l) })
      return { code, out: out.join('\n'), err: err.join('\n') }
    }
    const add = await run('crew', 'add', '--event', EVENT, '--role', 'hall', '--hall', 'main', '--label', 'Hall A manager')
    assert.equal(add.code, 0, add.err)
    const link = add.out.match(/https:\/\/example\.org\/crew\?t=([0-9a-f]{12})\.([0-9a-f]{16})/)
    assert.ok(link, add.out)
    assert.equal((await call('GET', '/api/crew', `${link[1]}.${link[2]}`)).status, 200)

    const list = await run('crew', 'list', '--event', EVENT)
    assert.match(list.out, new RegExp(`${link[1]}\\s+\\S+\\s+hall\\s+main\\s+Hall A manager\\s+active`))
    assert.doesNotMatch(list.out, /crew\?t=/)
    assert.match((await run('crew', 'list', '--event', EVENT, '--links')).out, /crew\?t=/)

    assert.equal((await run('crew', 'revoke', link[1])).code, 0)
    assert.equal((await call('GET', '/api/crew', `${link[1]}.${link[2]}`)).status, 401)
    assert.match((await run('crew', 'list', '--event', EVENT)).out, /revoked/)
    assert.equal((await run('crew', 'revoke', link[1])).code, 1)

    assert.equal((await run('crew', 'add', '--event', EVENT, '--role', 'hall', '--label', 'x')).code, 2)
    assert.equal((await run('crew', 'add', '--event', EVENT, '--role', 'hall', '--hall', 'nope', '--label', 'x')).code, 1)
    assert.equal((await run('crew', 'add', '--event', EVENT, '--role', 'control', '--label', 'Control')).code, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    if (saved !== undefined) process.env.DATABASE_URL = saved
  }
})

test('GET /api/crew says whether talk check-in is on', async () => {
  const on = await (await call('GET', '/api/crew', hallA)).json()
  assert.equal(on.scansOn, true)
  const quiet = await createLink({ eventSlug: 'quiet-conf-27', role: 'control', label: 'Quiet control' })
  const r = await call('GET', '/api/crew', quiet)
  assert.equal(r.status, 200)
  assert.equal((await r.json()).scansOn, false)
})

test('R30: a scan from a registration that is no longer confirmed is not counted in or out', async () => {
  await agenda([['m1', 'main', -5, 40]])
  await call('POST', '/api/crew/scan', hallA, { pass: passOf(reg), action: 'in', id: 'scan-000001' })
  await pg.query(`update registrations set status = 'cancelled' where id = $1`, [reg.id])
  const hall = await (await call('GET', '/api/crew', hallA)).json()
  assert.deepEqual(hall.counts, { m1: { in: 0, out: 0, registered: 0 } })
})
