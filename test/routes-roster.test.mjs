import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'

// Phase 1: the roster and review modules over HTTP.
//
// Run against a real Postgres rather than an injected fake. These routes exist
// to reach modules that were already tested in isolation, so the thing worth
// testing is the WIRING — that the route passes the arguments the module
// actually takes, and that the auth boundary holds. A fake that returns canned
// rows would pass whatever I wired, including the wrong thing.
//
// That is not hypothetical: writing these routes, `importPending` turned out to
// take `{ codePrefix, limit }` and not the `dryRun` I had assumed, and
// `teams.create` mints its own code rather than accepting one.
let PGlite = null
try { ({ PGlite } = await import('@electric-sql/pglite')) } catch { /* skipped below */ }

const skip = !PGlite && 'pglite not installed'
const ADMIN = 'test-admin-token'

function adapter(pg) {
  return async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) {
      const rs = await pg.exec(text)
      return rs[rs.length - 1]?.rows ?? []
    }
    return (await pg.query(text, vals)).rows
  }
}

async function boot() {
  const pg = new PGlite()
  _setDbForTests(adapter(pg))
  const S = await import('../lib/schema.js')
  await S.ensureSchema()
  await S.ensureScanSchema()
  await S.ensureJudgingSchema()
  await S.ensureFeedbackSchema()
  await S.ensureModuleSchema({ mentorNotes: true, coach: false })
  process.env.ADMIN_TOKEN = ADMIN
  process.env.COMMUNITY_CONFIG = 'community.config.example.js'
  const { handle } = await import('../lib/http/app.js')
  return { pg, handle }
}

const call = (handle, method, path, { token, body } = {}) => handle(new Request(
  `https://example.org${path}`,
  {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  },
))

test('registration is public, and refuses a row nobody could ever contact', { skip }, async () => {
  const { pg, handle } = await boot()
  try {
    const ok = await call(handle, 'POST', '/api/register', {
      body: { name: 'Anitha R', email: 'anitha@example.org', event: 'build-for-good-27', payload: { institution: 'CIT' } },
    })
    assert.equal(ok.status, 200, 'no token needed — registering is what a stranger does')

    // The example runs three events, all taking registrations: naming none is
    // ambiguous, and the answer says which ones there are.
    const which = await call(handle, 'POST', '/api/register', {
      body: { name: 'Anitha R', email: 'anitha@example.org' },
    })
    assert.equal(which.status, 400)
    const w = await which.json()
    assert.equal(w.error, 'event_required')
    assert.deepEqual(w.events, ['what-testing-is-for', 'build-for-good-27', 'riverside-conf-27'])

    for (const body of [{ name: 'X' }, { email: 'x@y.z' }, {}]) {
      const bad = await call(handle, 'POST', '/api/register', { body })
      assert.equal(bad.status, 400, `refused: ${JSON.stringify(body)}`)
    }
  } finally { _resetForTests(); await pg.close?.() }
})

test('every roster write refuses without the admin token', { skip }, async () => {
  const { pg, handle } = await boot()
  try {
    const guarded = [
      ['GET', '/api/teams'], ['POST', '/api/teams'], ['POST', '/api/teams/members'],
      ['POST', '/api/teams/archive'], ['GET', '/api/registrations/pending'],
      ['POST', '/api/registrations/import'], ['GET', '/api/proposal?team=X'],
      ['POST', '/api/proposal'], ['GET', '/api/review/queue'], ['POST', '/api/review'],
      ['GET', '/api/mentor-notes'], ['POST', '/api/mentor-notes'],
    ]
    for (const [method, path] of guarded) {
      const r = await call(handle, method, path, { body: method === 'POST' ? {} : undefined })
      assert.equal(r.status, 401, `${method} ${path} must refuse an anonymous caller`)
    }
  } finally { _resetForTests(); await pg.close?.() }
})

test('a team can be created, listed, and given a member', { skip }, async () => {
  const { pg, handle } = await boot()
  try {
    const made = await call(handle, 'POST', '/api/teams', { token: ADMIN, body: { name: 'Kaveri Collective', track: 'health' } })
    const { team } = await made.json()
    // The platform mints the code; the route must hand back what it was given
    // rather than anything it hoped for.
    assert.ok(team.code, 'a created team comes back with its minted code')

    const listed = await (await call(handle, 'GET', '/api/teams', { token: ADMIN })).json()
    assert.ok(listed.teams.some((t) => t.code === team.code))

    const { db } = await import('../lib/db.js')
    await db()`insert into participants (event_slug, code, email, name) values ('build-for-good-27','P1','p1@example.org','Bharath S')`

    const added = await call(handle, 'POST', '/api/teams/members', {
      token: ADMIN, body: { team: team.code, participant: 'P1' },
    })
    assert.equal(added.status, 200)
    const after = await (await call(handle, 'GET', '/api/teams', { token: ADMIN })).json()
    assert.equal(after.teams.find((t) => t.code === team.code).members, 1)
  } finally { _resetForTests(); await pg.close?.() }
})

test('removing somebody, or archiving a team, requires a reason', { skip }, async () => {
  // Not decoration. "Why is she on that team?" is asked more often than anyone
  // expects, and an unexplained removal is that conversation with no answer.
  const { pg, handle } = await boot()
  try {
    const noReason = await call(handle, 'POST', '/api/teams/members', {
      token: ADMIN, body: { action: 'remove', participant: 'P1' },
    })
    assert.equal(noReason.status, 400)
    assert.match(JSON.stringify(await noReason.json()), /reason_required/)

    const arch = await call(handle, 'POST', '/api/teams/archive', { token: ADMIN, body: { code: 'DEMO-01' } })
    assert.equal(arch.status, 400)
    assert.match(JSON.stringify(await arch.json()), /reason_required/)
  } finally { _resetForTests(); await pg.close?.() }
})

test('a proposal round-trips, and review reports the queue', { skip }, async () => {
  const { pg, handle } = await boot()
  try {
    const { team } = await (await call(handle, 'POST', '/api/teams', { token: ADMIN, body: { name: 'Field Notes' } })).json()

    const sent = await call(handle, 'POST', '/api/proposal', {
      token: ADMIN,
      body: { team: team.code, fields: { problem: 'A price board for a village market.', solution: 'Spoken, not typed.' } },
    })
    assert.equal(sent.status, 200)

    const got = await (await call(handle, 'GET', `/api/proposal?team=${team.code}`, { token: ADMIN })).json()
    assert.match(JSON.stringify(got.proposal), /village market/)

    const q = await (await call(handle, 'GET', '/api/review/queue', { token: ADMIN })).json()
    assert.ok(q.queue.some((r) => r.code === team.code), 'an unreviewed proposal is waiting')
  } finally { _resetForTests(); await pg.close?.() }
})

test('a mentor note with neither prose nor points is refused, not silently dropped', { skip }, async () => {
  // Its predecessor cleared the form whatever happened, and mentors watched
  // notes vanish believing they were filed. The route must pass the failure on.
  const { pg, handle } = await boot()
  try {
    const { team } = await (await call(handle, 'POST', '/api/teams', { token: ADMIN, body: { name: 'Second Opinion' } })).json()
    const r = await call(handle, 'POST', '/api/mentor-notes', {
      token: ADMIN, body: { team: team.code, author: 'A Mentor', note: '   ' },
    })
    assert.equal(r.status, 400)
    const b = await r.json()
    assert.equal(b.ok, false)
    assert.ok(b.error, 'the reason comes back rather than a bare failure')
  } finally { _resetForTests(); await pg.close?.() }
})

test('a caller mistake reads as a caller mistake, not a server fault', { skip }, async () => {
  // The modules throw sentences worth reading. Turning them all into a generic
  // 500 discards the sentence and tells an integrator the server is broken —
  // which is both wrong and the harder thing to debug. Found by sending
  // status:"green", which is not one of the four.
  const { pg, handle } = await boot()
  try {
    const { team } = await (await call(handle, 'POST', '/api/teams', { token: ADMIN, body: { name: 'Low Tide' } })).json()
    await call(handle, 'POST', '/api/proposal', { token: ADMIN, body: { team: team.code, fields: { problem: 'p' } } })

    const wrong = await call(handle, 'POST', '/api/review', {
      token: ADMIN, body: { team: team.code, status: 'green' },
    })
    assert.equal(wrong.status, 400, 'an invalid status is the caller\'s error')
    const body = await wrong.json()
    assert.match(body.detail, /must be one of/, 'and the reason survives')

    const unknown = await call(handle, 'POST', '/api/review', {
      token: ADMIN, body: { team: 'NOPE-1', status: 'validated' },
    })
    assert.equal(unknown.status, 400)

    // 'iterate' with nothing to act on is refused by the module, and the route
    // must pass that through rather than swallow it.
    const empty = await call(handle, 'POST', '/api/review', {
      token: ADMIN, body: { team: team.code, status: 'iterate' },
    })
    assert.equal(empty.status, 400)
    assert.match((await empty.json()).detail, /what to change/)

    const good = await call(handle, 'POST', '/api/review', {
      token: ADMIN, body: { team: team.code, status: 'validated', reviewer: 'test' },
    })
    assert.equal(good.status, 200)
  } finally { _resetForTests(); await pg.close?.() }
})

// I3. external_id is the import's key. A public body that could set it could
// claim a real buyer's ticket number first, and the buyer's own row would then
// be skipped by the import as "already there".
test('I3: /api/register ignores a client-supplied externalId, so it cannot block an import', { skip }, async () => {
  const { pg, handle } = await boot()
  try {
    const slug = 'riverside-conf-27'
    const res = await call(handle, 'POST', '/api/register', {
      body: { name: 'Mallory', email: 'mallory@example.org', event: slug, externalId: `ticket9:${slug}:R1001` },
    })
    assert.equal(res.status, 200)
    const [row] = (await pg.query("select external_id from registrations where email = 'mallory@example.org'")).rows
    assert.equal(row.external_id, null, 'a site sign-up never carries an external id')

    const { parseCsv } = await import('../lib/csv.js')
    const { planImport, applyImport } = await import('../lib/import.js')
    const { readFileSync } = await import('node:fs')
    const ticket9 = JSON.parse(readFileSync(new URL('../docs/import-mappings/ticket9.json', import.meta.url), 'utf8'))
    const plan = await planImport({ eventSlug: slug, rows: parseCsv('Receipt,Name,Email\nR1001,Asha Rao,asha@example.org\n'), mapping: ticket9 })
    assert.equal(plan.add.length, 1, 'the buyer is still to be added')
    assert.deepEqual(await applyImport(plan), { added: 1 })
    const buyer = (await pg.query("select external_id from registrations where email = 'asha@example.org'")).rows
    assert.deepEqual(buyer, [{ external_id: `ticket9:${slug}:R1001` }])
  } finally { _resetForTests(); await pg.close?.() }
})
