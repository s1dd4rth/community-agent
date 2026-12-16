// The Phase 2 flow, against a fake database.
//
// No live Postgres: these test the RULES, and the rules are where the previous
// system's scars are. A test that needs a database gets skipped on a laptop at
// 2 AM, which is exactly when you want it.
import { test } from 'node:test'
import assert from 'node:assert/strict'

// Minimal tagged-template fake: records queries and replays canned answers.
function fakeDb(answers = []) {
  const calls = []
  let i = 0
  const sql = (strings, ...vals) => {
    calls.push({ q: strings.join('?').replace(/\s+/g, ' ').trim(), vals })
    return Promise.resolve(answers[i++] ?? [])
  }
  sql.calls = calls
  return sql
}

const { _setDbForTests, _resetForTests } = await import('../lib/db.js')
const eventSlug = 'build-for-good-27'
const withDb = async (sqlFake, fn) => {
  _setDbForTests(sqlFake)
  try { return await fn() } finally { _resetForTests() }
}

test('an "iterate" review must say what to change', async () => {
  const { review } = await import('../lib/review.js')
  await withDb(fakeDb([[{ id: 1 }], [{ id: 9, version: 2 }]]), async () => {
    await assert.rejects(
      () => review('TEAM-001', { status: 'iterate', feedback: '   ', eventSlug }),
      /must say what to change/,
    )
  })
})

test('review rejects an unknown status', async () => {
  const { review } = await import('../lib/review.js')
  await withDb(fakeDb(), async () => {
    await assert.rejects(() => review('TEAM-001', { status: 'looks-fine', eventSlug }), /status must be one of/)
  })
})

test('removing somebody from a team requires a reason', async () => {
  const { removeMember } = await import('../lib/teams.js')
  await withDb(fakeDb(), async () => {
    await assert.rejects(() => removeMember('T4G-0001', { eventSlug }), /requires a reason/)
  })
})

test('archiving a team requires a reason', async () => {
  const { archive } = await import('../lib/teams.js')
  await withDb(fakeDb(), async () => {
    await assert.rejects(() => archive('TEAM-001', { eventSlug }), /requires a reason/)
  })
})

test('archive refuses when a member has already arrived', async () => {
  const { archive } = await import('../lib/teams.js')
  await withDb(fakeDb([[{ id: 1, code: 'TEAM-001', name: 'X' }]]), async () => {
    const res = await archive('TEAM-001', {
      reason: 'no-show',
      eventSlug,
      presentCheck: async () => [{ code: 'T4G-0009', name: 'Present Person' }],
    })
    assert.equal(res.refused, true)
    assert.equal(res.present[0].code, 'T4G-0009')
  })
})

test('an unchanged resubmission does not create a version', async () => {
  const { submit } = await import('../lib/proposals.js')
  const fields = { problem: 'same', solution: 'same' }
  await withDb(fakeDb([
    [{ id: 1, code: 'TEAM-001', status: 'submitted' }],
    [{ id: 7, version: 3, fields }],
  ]), async () => {
    const r = await submit('TEAM-001', fields, { eventSlug })
    assert.equal(r.unchanged, true)
    assert.equal(r.version, 3)
  })
})

test('repo name is a stable slug from track, code and name', async () => {
  const { repoName } = await import('../lib/repos/github.js')
  assert.equal(repoName({ track: 'health', code: 'TEAM-042', name: 'Team  Zed!' }), 'health-team-042-team-zed')
})

test('an invitation older than seven days reads as expired, not pending', async () => {
  const { audit } = await import('../lib/repos/github.js')
  const old = new Date(Date.now() - 9 * 86400000).toISOString()
  global.fetch = async (url) => ({
    status: 200, ok: true,
    json: async () => url.includes('/collaborators')
      ? [{ login: 'alice' }]
      : [{ invitee: { login: 'bob' }, created_at: old }],
  })
  const rows = await audit('org/repo', ['alice', 'bob', 'carol', ''], { token: 'x' })
  assert.equal(rows[0].state, 'accepted')
  assert.equal(rows[1].state, 'expired')
  assert.equal(rows[2].state, 'not_invited')
  assert.equal(rows[3].state, 'missing')
})

test('a repo is only provisioned for a validated team', async () => {
  const { provision } = await import('../lib/repos/index.js')
  await withDb(fakeDb([[{ id: 1, code: 'TEAM-001', name: 'X', track: 't', status: 'submitted' }]]), async () => {
    const r = await provision('TEAM-001', { org: 'o', token: 't', eventSlug })
    assert.equal(r.skipped, true)
    assert.match(r.reason, /not validated/)
  })
})
