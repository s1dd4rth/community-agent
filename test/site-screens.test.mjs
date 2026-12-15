// A community site built on the platform, with no hackathon behind it.
//
// A deployment can list meetups and nothing that runs teams. It used to serve
// the platform's whole event day anyway — a sign-up form recording people
// under no event, team pages, judging, the scanner. These pin what such a
// deployment answers instead. The config is passed inline, the way a
// serverless host carries one, so no file has to exist.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const CONFIG = {
  site: {
    name: 'Example Community',
    url: 'https://community.example.org',
  },
  events: [
    { slug: 'first-evening', title: 'A first evening', start: '2027-05-01', time: '18:30' },
    { slug: 'second-evening', title: 'A second evening', start: '2027-06-05', time: '18:30' },
  ],
}
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(CONFIG)
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')
const { eventsConfigured } = await import('../lib/config.js')
const { enabledAnywhere } = await import('../lib/events.js')

const ORIGIN = 'https://community.example.org'
const GET = (path) => handle(new Request(ORIGIN + path, { redirect: 'manual' }))

test('a site of meetups has events, runs no hackathon, and knows it', async () => {
  assert.equal(await eventsConfigured(), true)
  assert.equal(enabledAnywhere(CONFIG, 'teams'), false)
  assert.equal(enabledAnywhere(CONFIG, 'registration'), true)
})

test('/register sends somebody to the events, which is where every form is', async () => {
  const r = await GET('/register')
  assert.equal(r.status, 302, 'temporary: it is only true while no hackathon is configured')
  assert.equal(r.headers.get('location'), '/events')
})

test('every other hackathon screen is a real 404 with the site around it', async () => {
  // /scan is not here: it goes to /checkin, this site's own door screen. Nor
  // are the feedback screens: a meetup asks for feedback, so they are on.
  for (const p of ['/team', '/judge', '/print', '/ops']) {
    const r = await GET(p)
    assert.equal(r.status, 404, p)
    const body = await r.text()
    assert.match(body, /Example Community/, `${p} should be the site's own page, not the app shell`)
    assert.doesNotMatch(body, /<div id="root">/, p)
  }
})

test('a registration naming no event is refused rather than recorded under nothing', async () => {
  const r = await handle(new Request(`${ORIGIN}/api/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Asha', email: 'asha@example.org' }),
  }))
  assert.equal(r.status, 400)
  const body = await r.json()
  assert.equal(body.error, 'event_required')
  assert.deepEqual(body.events, ['first-evening', 'second-evening'], 'and says which events there are')
})
