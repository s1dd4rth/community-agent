// The seeded demo, booted for real: PGlite in process, the example config.
//
// `npm run demo` is the first thing a visitor runs. It has to show every kind of
// event the config names, not only the hackathon it grew out of, and nothing it
// seeds may look like a real person's address.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { startDemo } = await import('../lib/demo.js')
const { loadConfig } = await import('../lib/config.js')
const { listEvents } = await import('../lib/events.js')

const boot = startDemo()

test('the demo seeds every event in the example config', async () => {
  const { sql } = await boot
  const events = listEvents(await loadConfig())
  assert.ok(events.length >= 3, 'the example config names a meetup, a conference and a hackathon')
  for (const e of events) {
    const [{ n }] = await sql`select count(*)::int as n from registrations where event_slug = ${e.slug}`
    assert.ok(n > 0, `${e.slug} (${e.type}) has registrations`)
  }
  for (const e of events.filter((x) => x.type !== 'hackathon')) {
    const [{ n }] = await sql`select count(*)::int as n from checkins where event_slug = ${e.slug}`
    assert.ok(n > 0, `${e.slug} (${e.type}) has door check-ins`)
    const [{ r }] = await sql`select count(*)::int as r from registrations where event_slug = ${e.slug}`
    assert.ok(n < r, `${e.slug}: not everybody who registered turned up`)
  }
  const hack = events.find((e) => e.type === 'hackathon')
  const [{ n: teams }] = await sql`select count(*)::int as n from teams where event_slug = ${hack.slug}`
  assert.ok(teams > 0, 'the hackathon has teams')
})

test('demo names and addresses are invented', async () => {
  const { sql } = await boot
  const emails = [
    ...(await sql`select email from registrations`),
    ...(await sql`select email from participants`),
    ...(await sql`select email from judges where email is not null`),
  ].map((r) => r.email)
  assert.ok(emails.length > 0)
  const real = emails.filter((e) => !/@example\.org$/.test(e))
  assert.deepEqual(real, [], 'every seeded address ends @example.org')
})
