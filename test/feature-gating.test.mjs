// A feature switched off in every event leaves no trace: no tables, no routes,
// no screens. The config is passed inline and swapped between tests, which the
// router's gate reads per request — so turning judging on in one event turns
// its route on without a restart of anything but the config.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests, _resetForTests } from '../lib/db.js'
import { _resetForTests as resetConfig } from '../lib/config.js'

const MEETUP_ONLY = {
  site: { name: 'Example Community', url: 'https://example.org' },
  events: [{ slug: 'first-evening', title: 'A first evening', start: '2027-05-01', type: 'meetup' }],
}
const WITH_HACKATHON = {
  ...MEETUP_ONLY,
  events: [
    ...MEETUP_ONLY.events,
    {
      slug: 'build-day', title: 'Build day', start: '2027-06-01', type: 'hackathon',
      tracks: [{ id: 'open', label: 'Open track' }],
      rubric: {
        round: 'expo',
        dimensions: [{ id: 'impact', label: 'Impact', weight: 1, anchors: { 1: 'None.', 3: 'Some.', 5: 'Lots.' } }],
      },
    },
  ],
}

const use = (config) => {
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(config)
  resetConfig()
}
use(MEETUP_ONLY)
const { handle } = await import('../lib/http/app.js')

function adapter(pg) {
  return async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  }
}

const GET = (path, headers = {}) => handle(new Request('https://example.org' + path, { headers, redirect: 'manual' }))

test("a disabled feature's API 404s on a fresh database", async () => {
  use(MEETUP_ONLY)
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try {
    const { ensureForConfig } = await import('../lib/schema.js')
    await ensureForConfig(MEETUP_ONLY)
    // No judging tables exist; the handler must never be reached to find out.
    const r = await GET('/api/judge', { authorization: 'Bearer some-judge-code' })
    assert.equal(r.status, 404)
    assert.deepEqual(await r.json(), { ok: false, error: 'not_found' })
    // /api/print is a 404 too, not a 400 asking which event.
    const p = await GET('/api/print?kind=badges', { authorization: 'Bearer x' })
    assert.equal(p.status, 404)
  } finally {
    _resetForTests()
    await pg.close?.()
  }
})

test('enabling it in any event turns the route on', async () => {
  use(WITH_HACKATHON)
  _setDbForTests(() => Promise.resolve([]))
  try {
    const r = await GET('/api/judge')
    assert.notEqual(r.status, 404, 'judging is on in one event, so the route exists')
  } finally {
    _resetForTests()
    use(MEETUP_ONLY)
  }
})

test('ensureForConfig creates only what is enabled', async () => {
  const pg = new PGlite()
  const sql = adapter(pg)
  _setDbForTests(sql)
  try {
    const { ensureForConfig } = await import('../lib/schema.js')
    const made = await ensureForConfig(MEETUP_ONLY)
    for (const t of ['registrations', 'mail_optouts', 'page_views', 'topic_suggestions', 'mail_sends', 'checkins', 'feedback']) {
      assert.ok(made.includes(t), `expected ${t}`)
    }
    for (const t of ['teams', 'participants', 'scores', 'judges', 'scans', 'proposals']) {
      assert.ok(!made.includes(t), `did not expect ${t}`)
    }
    const rows = await sql`select table_name from information_schema.tables where table_schema = 'public'`
    const present = rows.map((r) => r.table_name)
    assert.ok(!present.includes('teams'), 'no teams table in the database')
    assert.ok(!present.includes('scores'), 'no scores table in the database')
    // Run again: never drops, never fails.
    assert.deepEqual((await ensureForConfig(MEETUP_ONLY)).sort(), made.sort())
  } finally {
    _resetForTests()
    await pg.close?.()
  }
})

test('/api/features lists each event\'s modules', async () => {
  use(WITH_HACKATHON)
  try {
    const r = await GET('/api/features')
    assert.equal(r.status, 200)
    const { events } = await r.json()
    assert.deepEqual(events.map((e) => e.slug), ['first-evening', 'build-day'])
    const [meetup, hack] = events
    assert.equal(meetup.type, 'meetup')
    assert.equal(meetup.title, 'A first evening')
    assert.equal(meetup.modules.judging, false)
    // Feedback is every event type's now: a meetup is asked on its pass.
    assert.equal(meetup.modules.feedback, true)
    assert.equal(meetup.modules.checkin, true)
    assert.equal(hack.modules.judging, true)
  } finally {
    use(MEETUP_ONLY)
  }
})

test('the SPA route table omits /judge when judging is off', async () => {
  const { screensFor } = await import('../lib/screens.js')
  const { listEvents } = await import('../lib/events.js')
  const meetupScreens = screensFor(listEvents(MEETUP_ONLY))
  assert.ok(!meetupScreens.includes('/judge'))
  assert.ok(!meetupScreens.includes('/scan'))
  assert.ok(meetupScreens.includes('/feedback'), 'a meetup is asked for feedback on its pass')
  assert.ok(meetupScreens.includes('/checkin'))
  assert.ok(screensFor(listEvents(WITH_HACKATHON)).includes('/judge'))

  // And the server agrees: the address is a 404, not an app shell.
  use(MEETUP_ONLY)
  const r = await GET('/judge')
  assert.equal(r.status, 404)
})

test('/api/dashboard answers when check-in is off in every event', async () => {
  const NO_CHECKIN = {
    ...MEETUP_ONLY,
    events: [{ ...MEETUP_ONLY.events[0], modules: { checkin: false } }],
  }
  use(NO_CHECKIN)
  const before = process.env.ADMIN_TOKEN
  process.env.ADMIN_TOKEN = 'admin-token-for-tests-0000000000'
  const pg = new PGlite()
  _setDbForTests(adapter(pg))
  try {
    const { ensureForConfig } = await import('../lib/schema.js')
    assert.ok(!(await ensureForConfig(NO_CHECKIN)).includes('checkins'))
    await pg.query("insert into registrations (email, name, event_slug) values ('asha@example.org', 'Asha', 'first-evening')")
    const r = await GET('/api/dashboard', { authorization: 'Bearer admin-token-for-tests-0000000000' })
    assert.equal(r.status, 200, await r.clone().text())
    const body = await r.json()
    assert.equal(body.ok, true)
  } finally {
    _resetForTests()
    await pg.close?.()
    if (before === undefined) delete process.env.ADMIN_TOKEN
    else process.env.ADMIN_TOKEN = before
    use(MEETUP_ONLY)
  }
})
