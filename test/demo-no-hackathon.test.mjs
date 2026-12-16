// A demo of a config with no hackathon in it — what `init` writes for a
// conference or a meetup series. It must still start and seed the doors; the
// hackathon credentials are simply absent.
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({
  timezone: 'Europe/London',
  site: { name: 'Example Meetups', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [
    { slug: 'first-evening', type: 'meetup', title: 'First evening', start: '2027-01-14' },
    { slug: 'day-one', type: 'conference', title: 'Day One', start: '2027-05-01' },
  ],
})

test('a config with no hackathon still demos, with every event seeded', async () => {
  const { startDemo } = await import('../lib/demo.js')
  const { sql, credentials } = await startDemo()
  for (const slug of ['first-evening', 'day-one']) {
    const [{ r }] = await sql`select count(*)::int as r from registrations where event_slug = ${slug}`
    const [{ c }] = await sql`select count(*)::int as c from checkins where event_slug = ${slug}`
    assert.ok(r > 0 && c > 0 && c < r, `${slug}: ${c} of ${r} checked in`)
  }
  assert.equal(credentials.event, null)
  assert.equal(credentials.station, null)
  assert.equal(credentials.judge, null)
  assert.ok(credentials.admin)
})
