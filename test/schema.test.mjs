import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'

// Build the real schema against a real Postgres, from empty.
//
// EVERY OTHER TEST INJECTS A FAKE `sql` THAT PATTERN-MATCHES QUERIES AND NEVER
// EXECUTES ANY DDL. That is the right shape for testing query logic and it is
// exactly why this went unnoticed: `participants.team_id` referenced `teams`
// nineteen lines before `teams` was created, so `ensureSchema()` failed on any
// empty database with `relation "teams" does not exist`. A platform that could
// not create its own schema, with a green suite.
//
// It survived because nothing ever ran the DDL: the fake swallows it, and no
// event had been set up from scratch. So this file runs the statements for
// real. PGlite is Postgres compiled to WASM — no server, no container, about
// 700ms — which makes "does our schema actually apply?" a unit test rather than
// something you find out on the night.
//
// If PGlite is not installed the file skips rather than fails, so a contributor
// running `npm test` without dev dependencies is not blocked by it. CI installs
// them, so CI runs it.
let PGlite = null
try { ({ PGlite } = await import('@electric-sql/pglite')) } catch { /* skipped below */ }

/** neon speaks tagged templates; PGlite speaks (text, params). */
function adapter(pg) {
  return async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    // A parameterless statement may be several statements; `query` runs one and
    // `exec` runs a batch. Getting this wrong reports a confusing syntax error
    // rather than "you sent me two statements".
    if (!vals.length) {
      const rs = await pg.exec(text)
      return rs[rs.length - 1]?.rows ?? []
    }
    return (await pg.query(text, vals)).rows
  }
}

const EXPECTED = [
  'coach_reviews', 'feedback', 'halls', 'sessions', 'judges', 'mentor_notes', 'participants',
  'presence_log', 'proposals', 'registrations', 'repo_access', 'repos',
  'reviews', 'scan_rejects', 'scans', 'scores', 'stations', 'team_events', 'teams',
]

test('the whole schema applies to an empty database', { skip: !PGlite && 'pglite not installed' }, async () => {
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try {
    const S = await import('../lib/schema.js')
    await S.ensureSchema()
    await S.ensureScanSchema()
    await S.ensureJudgingSchema()
    await S.ensureFeedbackSchema()
    await S.ensureModuleSchema({ mentorNotes: true, coach: true })
    await S.ensureAgendaSchema()
    await S.ensureAgendaSchema()    // a setup path that runs again

    const rows = await sql`
      select table_name from information_schema.tables
      where table_schema = 'public' order by 1`
    const got = rows.map((r) => r.table_name)
    for (const t of EXPECTED) assert.ok(got.includes(t), `missing table: ${t}`)
  } finally {
    _resetForTests()
    await pg.close?.()
  }
})

test('applying it twice is a no-op, because setup paths get run again', { skip: !PGlite && 'pglite not installed' }, async () => {
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try {
    const S = await import('../lib/schema.js')
    await S.ensureSchema()
    await S.ensureSchema()          // the whole point of `if not exists`
    await S.ensureScanSchema()
    await S.ensureScanSchema()
    const [{ n }] = await sql`select count(*)::int as n from teams`
    assert.equal(n, 0, 'a second run must not disturb the tables it already made')
  } finally {
    _resetForTests()
    await pg.close?.()
  }
})

test('a participant cannot be attached to a team that does not exist', { skip: !PGlite && 'pglite not installed' }, async () => {
  // The foreign key whose ordering caused all this. Worth asserting that it is
  // actually enforced rather than merely declared.
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try {
    const S = await import('../lib/schema.js')
    await S.ensureSchema()
    await assert.rejects(
      () => sql`insert into participants (code, email, name, team_id) values ('P1','a@b.c','A', 999999)`,
      /foreign key|violates/i,
    )
  } finally {
    _resetForTests()
    await pg.close?.()
  }
})
