import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'

// Forming a team without an organiser doing it for you.
//
// Until now `POST /api/teams` was admin-only, so the first thing a participant
// does at an event was the one thing they could not do themselves.
process.env.BADGE_SECRET = 'test-badge-secret-not-a-real-one'
process.env.HACKATHON_CONFIG = 'hackathon.config.example.js'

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

const { signScoped } = await import('../lib/badges.js')
const { newJoinCode, normaliseJoinCode } = await import('../lib/teams.js')
const { handle } = await import('../lib/http/app.js')

const q = (code) => `c=${code}&s=${signScoped('team', code)}`
const GET = (path) => handle(new Request(`https://example.org${path}`))
const POST = (path, body) => handle(new Request(`https://example.org${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}))

/** Six people, none on a team. */
async function seed(sql) {
  const S = await import('../lib/schema.js')
  await S.ensureSchema()
  for (let i = 1; i <= 6; i++) {
    await sql`insert into participants (code, email, name, status)
              values (${`T4G-000${i}`}, ${`p${i}@example.org`}, ${`Person ${i}`}, 'active')`
  }
  await sql`update participants set status = 'withdrawn' where code = 'T4G-0006'`
}

const withDb = async (fn) => {
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try { await seed(sql); await fn(sql) } finally { _resetForTests(); await pg.close?.() }
}

const createTeam = (who, name) => POST(`/api/team/create?${q(who)}`, { name })
const join = (who, joinCode) => POST(`/api/team/join?${q(who)}`, { joinCode })

test('the join code never contains a character people misread', () => {
  // It is read aloud in a hall with four hundred people in it. 0/O and 1/I/L
  // are the whole reason a code gets typed wrong, and a wrong code sends two
  // people to the help desk to find out whose fault it was.
  const codes = Array.from({ length: 400 }, newJoinCode)
  for (const c of codes) {
    assert.match(c, /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/, `${c} contains a confusable character`)
  }
  assert.ok(new Set(codes).size > 395, 'join codes are not random enough')
})

test('a code is not folded onto some other team\'s code', () => {
  // The usual trick is mapping O to 0 and I to 1. That works when one of the
  // pair is canonical. Here neither is — both were excluded from the generator
  // — so folding would invent a target and could hand somebody a DIFFERENT
  // team. Case and the spaces people add when reading aloud are all that go.
  assert.equal(normaliseJoinCode(' k7f3 qm '), 'K7F3QM')
  assert.equal(normaliseJoinCode('K7F3-QM'), 'K7F3QM')
  assert.equal(normaliseJoinCode('K0F3QM'), 'K0F3QM', 'a 0 stays a 0 and simply will not match')
})

test('a participant can form a team and is on it', { skip }, async () => {
  await withDb(async () => {
    const r = await createTeam('T4G-0001', 'Kaveri Collective')
    assert.equal(r.status, 200)
    const d = await r.json()
    assert.match(d.joinCode, /^[A-Z2-9]{6}$/)

    const mine = await (await GET(`/api/team?${q('T4G-0001')}`)).json()
    assert.equal(mine.team.name, 'Kaveri Collective')
    assert.equal(mine.members.length, 1)
    assert.equal(mine.members[0].code, 'T4G-0001')
  })
})

test('a teammate joins with the code, and only with the right one', { skip }, async () => {
  await withDb(async () => {
    const { joinCode } = await (await createTeam('T4G-0001', 'Kaveri')).json()

    assert.equal((await join('T4G-0002', joinCode)).status, 200)
    const mine = await (await GET(`/api/team?${q('T4G-0002')}`)).json()
    assert.equal(mine.team.name, 'Kaveri')
    assert.equal(mine.members.length, 2)

    // Lower case and read-aloud spacing are the same code.
    const other = await (await createTeam('T4G-0004', 'Noyyal')).json()
    assert.equal((await join('T4G-0005', other.joinCode.toLowerCase())).status, 200)
  })
})

test('a wrong code says so rather than failing vaguely', { skip }, async () => {
  await withDb(async () => {
    await createTeam('T4G-0001', 'Kaveri')
    const r = await join('T4G-0002', 'ZZZZZZ')
    assert.equal(r.status, 404)
    const d = await r.json()
    assert.equal(d.error, 'unknown_code')
    assert.match(d.detail, /six characters/)
  })
})

test('the join code is only visible to somebody already on the team', { skip }, async () => {
  // It is the credential for joining. Anyone who can read it can walk in.
  await withDb(async () => {
    const { joinCode } = await (await createTeam('T4G-0001', 'Kaveri')).json()
    const outsider = await (await GET(`/api/team?${q('T4G-0002')}`)).json()
    assert.equal(outsider.ok, false, 'somebody with no team cannot read a team page')
    assert.equal(JSON.stringify(outsider).includes(joinCode), false, 'the join code leaked to a non-member')

    const member = await (await GET(`/api/team?${q('T4G-0001')}`)).json()
    assert.equal(member.joinCode, joinCode)
  })
})

test('a team fills up and says so', { skip }, async () => {
  // The example config does not set a size, so this is the default of four —
  // the size T4G actually ran.
  await withDb(async () => {
    const { joinCode } = await (await createTeam('T4G-0001', 'Kaveri')).json()
    for (const p of ['T4G-0002', 'T4G-0003', 'T4G-0004']) {
      assert.equal((await join(p, joinCode)).status, 200, p)
    }
    const r = await join('T4G-0005', joinCode)
    assert.equal(r.status, 409)
    assert.equal((await r.json()).error, 'team_full')
  })
})

test('joining does not silently move somebody off the team they are on', { skip }, async () => {
  // Leaving a team is a conversation with a reason attached and an organiser
  // in it. A join code should not be able to have that conversation for you.
  await withDb(async () => {
    await createTeam('T4G-0001', 'Kaveri')
    const other = await (await createTeam('T4G-0002', 'Noyyal')).json()

    const r = await join('T4G-0001', other.joinCode)
    assert.equal(r.status, 409)
    assert.equal((await r.json()).error, 'already_on_a_team')

    const still = await (await GET(`/api/team?${q('T4G-0001')}`)).json()
    assert.equal(still.team.name, 'Kaveri')
  })
})

test('somebody already on a team cannot create a second one', { skip }, async () => {
  await withDb(async () => {
    await createTeam('T4G-0001', 'Kaveri')
    const r = await createTeam('T4G-0001', 'Kaveri Again')
    assert.equal(r.status, 409)
    assert.equal((await r.json()).error, 'already_on_a_team')
  })
})

test('a withdrawn participant cannot form or join anything', { skip }, async () => {
  await withDb(async () => {
    const { joinCode } = await (await createTeam('T4G-0001', 'Kaveri')).json()
    assert.equal((await createTeam('T4G-0006', 'Ghost')).status, 403)
    assert.equal((await join('T4G-0006', joinCode)).status, 403)
  })
})

test('an unsigned request forms nothing', { skip }, async () => {
  await withDb(async () => {
    assert.equal((await POST('/api/team/create?c=T4G-0001&s=nope', { name: 'X' })).status, 401)
    assert.equal((await POST('/api/team/join?c=T4G-0001&s=nope', { joinCode: 'ABC123' })).status, 401)
  })
})

test('a team needs a name', { skip }, async () => {
  await withDb(async () => {
    const r = await createTeam('T4G-0001', '   ')
    assert.equal(r.status, 400)
    assert.equal((await r.json()).error, 'name_required')
  })
})
