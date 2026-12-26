import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'

// The participant credential, against a real database.
//
// PGlite rather than the pattern-matching fake the older tests use, because
// almost everything worth asserting here is a JOIN or a status column — "can
// this person act for this team" is a question about rows, and a fake that
// returns whatever the query text suggests would answer it by agreeing with me.
process.env.BADGE_SECRET = 'test-badge-secret-not-a-real-one'
process.env.COMMUNITY_CONFIG = 'community.config.example.js'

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

const { sign, signScoped, teamUrl } = await import('../lib/badges.js')
const { handle } = await import('../lib/http/app.js')

const GET = (path) => handle(new Request(`https://example.org${path}`))
const POST = (path, body) => handle(new Request(`https://example.org${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}))

/** A live event: two teams, one member each, plus a spare with no team. */
async function seed(sql) {
  const S = await import('../lib/schema.js')
  await S.ensureSchema()
  await sql`insert into teams (code, name, status) values ('TEAM-001', 'Kaveri', 'forming')`
  await sql`insert into teams (code, name, status) values ('TEAM-002', 'Noyyal', 'forming')`
  const [a] = await sql`select id from teams where code = 'TEAM-001'`
  const [b] = await sql`select id from teams where code = 'TEAM-002'`
  await sql`insert into participants (code, email, name, team_id, status)
            values ('T4G-0001', 'a@example.org', 'Anitha', ${a.id}, 'active')`
  await sql`insert into participants (code, email, name, team_id, status)
            values ('T4G-0002', 'b@example.org', 'Bala', ${b.id}, 'active')`
  await sql`insert into participants (code, email, name, team_id, status)
            values ('T4G-0003', 'c@example.org', 'Chitra', null, 'active')`
  await sql`insert into participants (code, email, name, team_id, status)
            values ('T4G-0004', 'd@example.org', 'Divya', ${a.id}, 'withdrawn')`
}

const withDb = async (fn) => {
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try { await seed(sql); await fn(sql) } finally { _resetForTests(); await pg.close?.() }
}

/** The link a real participant would be emailed. */
const linkFor = (code) => `/api/team?c=${code}&s=${signScoped('team', code)}`

test('a badge signature is not a team credential', { skip }, async () => {
  // THE POINT OF THE WHOLE DESIGN. A badge is public: it hangs on a lanyard and
  // spends two days face up on tables, and its QR deliberately carries no
  // secret. If the same signature also authorised writing the team's proposal,
  // then photographing somebody's badge across a room would be enough to
  // rewrite the thing their event is judged on.
  await withDb(async () => {
    const badge = sign('T4G-0001')
    const r = await GET(`/api/team?c=T4G-0001&s=${badge}`)
    assert.equal(r.status, 401)
    assert.equal((await r.json()).error, 'bad_link')
  })
})

test('a team credential is not a badge', { skip }, async () => {
  // The same separation read from the other side: someone emailed a team link
  // cannot present it at a scanning desk as proof of identity.
  await withDb(async () => {
    const team = signScoped('team', 'T4G-0001')
    const r = await GET(`/api/scan?c=T4G-0001&s=${team}`)
    assert.notEqual(r.status, 200)
  })
})

test('scopes do not collide even when the codes are identical', { skip }, async () => {
  // Participant and team codes are `${prefix}-${digits}` with a CONFIGURABLE
  // prefix, kept apart today only by zero-padding width. Nothing enforces that.
  // Signing the bare string would make a collision silently turn one credential
  // into the other, so the scope goes inside the HMAC.
  assert.notEqual(signScoped('team', 'X-1'), signScoped('judge', 'X-1'))

  // ASSERTED ON THE DIGEST, NOT ON A REJECTED REQUEST. The endpoint test above
  // passes even with the scope stripped out of the HMAC, because a badge
  // signature is 8 hex and a team one is 16, so the length check refuses it
  // before the bytes are ever compared. That is an accident of truncation
  // rather than the defence, and it would keep the suite green over a live hole
  // the day somebody equalises the lengths.
  //
  // If the two shared an HMAC input, the longer digest would BEGIN with the
  // shorter one. Comparing prefixes tests the property itself and does not care
  // how either is truncated.
  const badge = sign('X-1')
  assert.ok(!signScoped('team', 'X-1').startsWith(badge),
    'the team signature is the badge signature with more of it — the scope is not reaching the HMAC')
})

test('a valid link returns that participant and their own team', { skip }, async () => {
  await withDb(async () => {
    const r = await GET(linkFor('T4G-0001'))
    assert.equal(r.status, 200)
    const d = await r.json()
    assert.equal(d.you.name, 'Anitha')
    assert.equal(d.team.code, 'TEAM-001')
    assert.equal(d.members.length, 1, 'the withdrawn member is not listed')
  })
})

test('the caller cannot name a team, only prove who they are', { skip }, async () => {
  // The team is looked up from the participant every time. A `team` parameter
  // is the obvious convenience and it is the whole vulnerability: it would let
  // any valid link read and rewrite any team in the event.
  await withDb(async () => {
    const r = await GET(`${linkFor('T4G-0001')}&team=TEAM-002&team_code=TEAM-002`)
    const d = await r.json()
    assert.equal(d.team.code, 'TEAM-001')
  })
})

test('a withdrawn participant is refused, and told which problem it is', { skip }, async () => {
  // Their signature still verifies — it is a fact about the code, not about
  // their standing. Standing is a database question and this is the only place
  // it gets asked.
  await withDb(async () => {
    const r = await GET(linkFor('T4G-0004'))
    assert.equal(r.status, 403)
    assert.equal((await r.json()).error, 'inactive')
  })
})

test('somebody with no team is told that, not that their link is broken', { skip }, async () => {
  // Two different problems with two different remedies. A page that cannot tell
  // them apart sends everyone to the wrong one.
  await withDb(async () => {
    const r = await GET(linkFor('T4G-0003'))
    assert.equal(r.status, 409)
    assert.equal((await r.json()).error, 'no_team')
  })
})

test('a submission is attributed to the person, not the team', { skip }, async () => {
  // The reason the credential is per participant at all.
  await withDb(async () => {
    const r = await POST(`/api/team/proposal?c=T4G-0001&s=${signScoped('team', 'T4G-0001')}`,
      { fields: { problem: 'Buses do not come.', solution: 'Tell people when they will.' } })
    assert.equal(r.status, 200)

    const d = await (await GET(linkFor('T4G-0001'))).json()
    assert.equal(d.proposal.version, 1)
    assert.equal(d.proposal.submittedBy, 'T4G-0001')
    assert.equal(d.proposal.fields.problem, 'Buses do not come.')
  })
})

test('the form writes the field names the review pipeline reads', { skip }, async () => {
  // The bug this pins down was invisible from both ends. The form worked, the
  // save succeeded, the proposal stored exactly what was typed — and the coach
  // read `target_users`, which the form called `users`, so every honestly
  // completed proposal looked unanswered to the thing that reviews it.
  //
  // Nothing would have failed. The teams would have found out.
  const { SUBSTANTIVE } = await import('../lib/coach/index.js')
  await withDb(async () => {
    const fields = Object.fromEntries(SUBSTANTIVE.map((k) => [k, `something about ${k}`]))
    const r = await POST(`/api/team/proposal?c=T4G-0001&s=${signScoped('team', 'T4G-0001')}`, { fields })
    assert.equal(r.status, 200)

    const d = await (await GET(linkFor('T4G-0001'))).json()
    for (const k of SUBSTANTIVE) {
      assert.equal(d.proposal.fields[k], `something about ${k}`,
        `the form cannot write ${k}, which the coach reads`)
    }
  })
})

test('fields nobody asked for are dropped rather than stored', { skip }, async () => {
  // Reachable by several hundred people. A proposal row that accepts arbitrary
  // keys is a place to put arbitrary things.
  await withDb(async () => {
    await POST(`/api/team/proposal?c=T4G-0001&s=${signScoped('team', 'T4G-0001')}`,
      { fields: { problem: 'Real.', status: 'validated', score: 99, '<script>': 'x' } })
    const d = await (await GET(linkFor('T4G-0001'))).json()
    assert.deepEqual(Object.keys(d.proposal.fields), ['problem'])
  })
})

test('an unsigned link gets nothing', { skip }, async () => {
  await withDb(async () => {
    assert.equal((await GET('/api/team?c=T4G-0001')).status, 401)
    assert.equal((await GET('/api/team?c=T4G-0001&s=deadbeefdeadbeef')).status, 401)
    assert.equal((await POST('/api/team/proposal?c=T4G-0001&s=nope', { fields: { problem: 'x' } })).status, 401)
  })
})

test('the emailed link is the shape the page expects', { skip }, async () => {
  // A link built by the sender and a link parsed by the server are two halves
  // that have been wrong before: 256 feedback links once went out signed with a
  // key the server did not hold. This asserts the two agree.
  await withDb(async () => {
    const url = new URL(teamUrl('https://example.org', 'T4G-0001'))
    assert.equal(url.pathname, '/team')
    const r = await GET(`/api/team?${url.searchParams}`)
    assert.equal(r.status, 200)
  })
})
