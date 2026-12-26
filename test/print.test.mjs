import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'

// What gets printed, against a real database.
//
// Paper has no undo, so the assertions here are mostly about REFUSING: a badge
// run started without a signing key is four hundred pieces of cardstock that
// fail at the door, found by the queue rather than by anybody who could fix it.
process.env.COMMUNITY_CONFIG = 'community.config.example.js'
process.env.ADMIN_TOKEN = 'print-test-admin-token'

let PGlite = null
try { ({ PGlite } = await import('@electric-sql/pglite')) } catch { /* skipped below */ }
const skip = !PGlite && 'pglite not installed'

const adapter = (pg) => async (strings, ...vals) => {
  const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
  if (!vals.length) {
    const rs = await pg.exec(text)
    return rs[rs.length - 1]?.rows ?? []
  }
  return (await pg.query(text, vals)).rows
}

const { handle } = await import('../lib/http/app.js')

const GET = (path, token = process.env.ADMIN_TOKEN) => handle(new Request(
  `https://example.org${path}`,
  token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
))

async function seed(sql) {
  const S = await import('../lib/schema.js')
  await S.ensureSchema()
  await S.ensureScanSchema()
  // principal() tries station tokens and then judge codes before giving up, so
  // both tables must exist or an unrecognised token raises instead of being
  // refused. bin/setup.mjs creates all of them; a test that creates only some
  // is testing a database no real deployment has.
  await S.ensureJudgingSchema()
  await sql`insert into teams (event_slug, code, name, track, status, attributes)
            values ('build-for-good-27', 'TEAM-001', 'Kaveri', 'health', 'validated', '{"table":"12","room":"202"}'::jsonb)`
  await sql`insert into teams (event_slug, code, name, status) values ('build-for-good-27', 'TEAM-002', 'Noyyal', 'forming')`
  const [a] = await sql`select id from teams where code = 'TEAM-001'`
  const [b] = await sql`select id from teams where code = 'TEAM-002'`

  await sql`insert into participants (event_slug, code, email, name, team_id, attributes)
            values ('build-for-good-27', 'T4G-0001', 'a@example.org', 'Anitha R', ${a.id}, '{"institution":"A College"}'::jsonb)`
  await sql`insert into participants (event_slug, code, email, name, team_id)
            values ('build-for-good-27', 'T4G-0002', 'b@example.org', 'Bala S', ${b.id})`
  // Registered, never joined a team, never arrived.
  await sql`insert into participants (event_slug, code, email, name) values ('build-for-good-27', 'T4G-0003', 'c@example.org', 'Chitra M')`
  await sql`insert into participants (event_slug, code, email, name, status)
            values ('build-for-good-27', 'T4G-0004', 'd@example.org', 'Divya K', 'withdrawn')`

  // Every row is the example hackathon's: printing is for one event.
  // Only two of them actually turned up.
  await sql`insert into scans (event_slug, participant_code, kind, station) values ('build-for-good-27', 'T4G-0001', 'checkin', 'Gate A')`
  await sql`insert into scans (event_slug, participant_code, kind, station) values ('build-for-good-27', 'T4G-0002', 'checkin', 'Gate A')`
}

const withDb = async (fn) => {
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try { await seed(sql); await fn(sql) } finally { _resetForTests(); await pg.close?.() }
}

const body = async (path, token) => (await GET(path, token)).json()

test('a badge run with no signing key is refused, not half-produced', { skip }, async () => {
  // THE ONE THAT MATTERS. Without BADGE_SECRET every QR would carry a
  // signature the scanner rejects — and it would all look completely fine
  // until a queue formed at a door on the morning.
  const had = process.env.BADGE_SECRET
  delete process.env.BADGE_SECRET
  try {
    await withDb(async () => {
      const r = await GET('/api/print?kind=badges')
      assert.equal(r.status, 409)
      const d = await r.json()
      assert.equal(d.error, 'not_signed')
      assert.match(d.detail, /BADGE_SECRET/)
      assert.equal(d.items, undefined, 'a refusal must not also return a list')
    })
  } finally { if (had) process.env.BADGE_SECRET = had }
})

test('badges carry a signature the scanner accepts', { skip }, async () => {
  process.env.BADGE_SECRET = 'print-test-badge-secret-value'
  await withDb(async () => {
    const d = await body('/api/print?kind=badges')
    const p = d.items.find((x) => x.code === 'T4G-0001')

    // Not "a signature exists" — the same endpoint the scanner uses has to
    // accept it. Signing and verifying agreeing is the whole property.
    const scan = await handle(new Request(`https://example.org/api/scan?c=${p.code}&s=${p.sig}`))
    assert.notEqual(scan.status, 401, 'the scanner rejected a badge this endpoint just printed')
  })
})

test('a withdrawn person gets no badge', { skip }, async () => {
  process.env.BADGE_SECRET = 'print-test-badge-secret-value'
  await withDb(async () => {
    const d = await body('/api/print?kind=badges')
    assert.equal(d.items.some((p) => p.code === 'T4G-0004'), false)
    assert.equal(d.items.length, 3)
  })
})

test('somebody with no team gets a badge that says so', { skip }, async () => {
  // Not a gap where a team should be. The person at the desk needs to see it,
  // and a blank looks like a printing fault rather than a fact.
  process.env.BADGE_SECRET = 'print-test-badge-secret-value'
  await withDb(async () => {
    const d = await body('/api/print?kind=badges')
    const solo = d.items.find((p) => p.code === 'T4G-0003')
    assert.equal(solo.team, null)
    assert.equal(solo.name, 'Chitra M')
  })
})

test('certificates go to people who attended, and absentees come back marked', { skip }, async () => {
  // A certificate saying somebody took part in an event they never reached
  // devalues every other one in the room. But filtering absentees out entirely
  // makes the list impossible to check against anything, so they return with
  // attended: false and the screen greys them.
  await withDb(async () => {
    const d = await body('/api/print?kind=certificates')
    const by = Object.fromEntries(d.items.map((p) => [p.code, p]))
    assert.equal(by['T4G-0001'].attended, true)
    assert.equal(by['T4G-0002'].attended, true)
    assert.equal(by['T4G-0003'].attended, false, 'never checked in')
    assert.equal(by['T4G-0004'], undefined, 'withdrawn people are not on the list at all')
  })
})

test('a certificate carries the event name, not "the event"', { skip }, async () => {
  await withDb(async () => {
    const d = await body('/api/print?kind=certificates')
    assert.ok(d.event, 'no event name came back, so every certificate would read "the event"')
  })
})

test('table cards carry what a judge needs to find the table', { skip }, async () => {
  await withDb(async () => {
    const d = await body('/api/print?kind=tents')
    const t = d.items.find((x) => x.code === 'TEAM-001')
    assert.equal(t.name, 'Kaveri')
    assert.equal(t.table, '12')
    assert.equal(t.room, '202')
    assert.equal(t.members, 1)
    // The track's LABEL, not its slug. "health" on a card in a hall means
    // nothing to somebody who has not read the config.
    assert.notEqual(t.trackLabel, 'health')
    assert.ok(t.trackLabel)
  })
})

test('role cards carry a role and never a name', { skip }, async () => {
  // The event this came from printed these from a hardcoded list of named
  // organisers and volunteers. The roster changes on the morning, and a
  // printed sheet that disagrees with the room is worse than a blank one.
  await withDb(async () => {
    const d = await body('/api/print?kind=roles')
    assert.ok(d.items.length >= 4)
    for (const r of d.items) {
      assert.ok(r.label && r.note && r.hue)
      assert.equal('name' in r, false)
    }
  })
})

test('printing is admin-only, because the list is a way in', { skip }, async () => {
  // Every participant's name next to a working badge signature is enough to
  // walk through check-in as somebody else.
  process.env.BADGE_SECRET = 'print-test-badge-secret-value'
  await withDb(async () => {
    assert.equal((await GET('/api/print?kind=badges', null)).status, 401)
    assert.equal((await GET('/api/print?kind=badges', 'not-the-admin-token')).status, 401)
  })
})

test('an unknown artefact says what it can make', { skip }, async () => {
  await withDb(async () => {
    const r = await GET('/api/print?kind=posters')
    assert.equal(r.status, 400)
    const d = await r.json()
    assert.match(d.detail, /badges/)
    assert.match(d.detail, /certificates/)
  })
})

// I5. Certificates read `scans` whatever the event switched on, so a hackathon
// with print on and badge scanning off answered 500 (no such table). Arrival
// now comes from check-ins when the door has them, and is otherwise said to be
// untracked — never read from a table whose feature is off.
async function withEventConfig(modules, fn) {
  const { _resetForTests: resetConfig } = await import('../lib/config.js')
  const config = {
    timezone: 'Asia/Kolkata',
    site: { name: 'Example Community', url: 'https://example.org' },
    mail: { from: 'Example <hello@example.org>', provider: 'console' },
    events: [{
      slug: 'paper-hack', type: 'hackathon', title: 'Paper Hack', start: '2027-03-06', modules,
      tracks: [{ id: 'open', label: 'Open' }],
      rubric: { round: 'expo', dimensions: [{ id: 'impact', label: 'Impact', weight: 1 }] },
    }],
  }
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(config)
  resetConfig()
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try {
    const { ensureForConfig } = await import('../lib/schema.js')
    const { validate } = await import('../lib/config.js')
    validate(config)
    const tables = await ensureForConfig(config)
    assert.ok(tables.includes('teams'))
    assert.ok(!tables.includes('scans'), 'badge scanning is off: no scans table exists to read')
    const [t] = await sql`insert into teams (event_slug, code, name, status) values ('paper-hack', 'TEAM-001', 'Kaveri', 'validated') returning id`
    const [ra] = await sql`insert into registrations (email, name, event_slug) values ('a@example.org', 'Anitha R', 'paper-hack') returning id`
    await sql`insert into registrations (email, name, event_slug) values ('b@example.org', 'Bala S', 'paper-hack')`
    await sql`insert into participants (event_slug, code, email, name, team_id, registration_id)
              values ('paper-hack', 'PH-0001', 'a@example.org', 'Anitha R', ${t.id}, ${ra.id})`
    await sql`insert into participants (event_slug, code, email, name, team_id)
              values ('paper-hack', 'PH-0002', 'b@example.org', 'Bala S', ${t.id})`
    await fn(sql, ra)
  } finally {
    Reflect.deleteProperty(process.env, 'COMMUNITY_CONFIG_JSON')
    resetConfig()
    _resetForTests()
    await pg.close?.()
  }
}

test('I5: print on, badge scanning off, check-in on: certificates read arrival from check-ins', { skip }, async () => {
  await withEventConfig({ scanKinds: false, checkin: true }, async (sql, ra) => {
    await sql`insert into checkins (registration_id, event_slug, desk) values (${ra.id}, 'paper-hack', 'door')`
    const r = await GET('/api/print?kind=certificates&event=paper-hack')
    assert.equal(r.status, 200)
    const d = await r.json()
    const by = Object.fromEntries(d.items.map((p) => [p.code, p.attended]))
    assert.deepEqual(by, { 'PH-0001': true, 'PH-0002': false })
    assert.equal(d.note, undefined)
  })
})

test('I5: print on, badge scanning and check-in off: everyone eligible, and the response says arrival is not tracked', { skip }, async () => {
  await withEventConfig({ scanKinds: false, checkin: false }, async () => {
    const r = await GET('/api/print?kind=certificates&event=paper-hack')
    assert.equal(r.status, 200)
    const d = await r.json()
    assert.deepEqual(d.items.map((p) => [p.code, p.attended]), [['PH-0001', true], ['PH-0002', true]])
    assert.match(d.note, /^Arrival is not tracked for this event/)
  })
})
