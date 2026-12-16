import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBuilt } from '../lib/http/spa.js'

// The SPA fallback: who answers a path no route claimed.
//
// These run whether or not `dist/` exists, because `npm test` deliberately does
// not build — a contributor working on the API should not have to install a
// front-end toolchain to run the suite, and CI checks that promise. So the
// assertions branch on isBuilt() rather than assuming either state.
process.env.COMMUNITY_CONFIG = 'community.config.example.js'
const { handle } = await import('../lib/http/app.js')

const GET = (path) => handle(new Request(`https://example.org${path}`))

test('an unknown API path is JSON, never the app shell', async () => {
  // The one case worth being strict about. A caller with a typo in an endpoint
  // needs to be told that; handing them an HTML document to parse turns a
  // one-line fix into an afternoon.
  const r = await GET('/api/definitely-not-a-route')
  assert.equal(r.status, 404)
  assert.match(r.headers.get('content-type'), /application\/json/)
  assert.equal((await r.json()).error, 'not_found')
})

test('every screen is a route in the app now', {
  skip: !isBuilt() && 'run `npm run build` to exercise this',
}, async () => {
  // There is no pages.js any more and public/ is gone: the scanner, the
  // operations screen and both feedback screens are client-side routes served
  // by the fallback. What has to stay true is that each still ANSWERS — a
  // volunteer typing /scan or somebody following a feedback link must never
  // meet a 404.
  for (const p of ['/scan', '/checkin', '/ops', '/feedback', '/feedback/summary', '/team', '/register', '/judge', '/print']) {
    const r = await GET(p)
    assert.equal(r.status, 200, p)
    assert.match(r.headers.get('content-type'), /text\/html/, p)
  }
})

test('with a hackathon configured, /scan is the badge scanner, not the door screen', async () => {
  // A community site with no hackathon sends /scan to /checkin. Here there is
  // one, and a volunteer typing /scan must get the scanner, built or not.
  const r = await GET('/scan')
  assert.notEqual(r.status, 302)
  assert.equal(r.headers.get('location'), null)
})

test('a traversal out of dist never returns a file from the repository', async () => {
  // URL parsing normalises most of these before the handler sees them, and the
  // prefix check catches the rest. Both layers, because relying on the first
  // alone means an encoding trick is the whole exploit.
  const attempts = [
    '/assets/../../package.json',
    '/assets/%2e%2e/%2e%2e/package.json',
    '/../package.json',
    '/assets/..%2f..%2fpackage.json',
  ]
  for (const p of attempts) {
    const r = await GET(p)
    const body = await r.text()
    assert.ok(!body.includes('"@neondatabase/serverless"'), `leaked package.json via ${p}`)
    assert.ok(!body.includes('DATABASE_URL='), `leaked an env file via ${p}`)
  }
})

test('POST to an unclaimed path is not answered with a page', async () => {
  const r = await handle(new Request('https://example.org/whatever', { method: 'POST' }))
  assert.equal(r.status, 404)
  assert.match(r.headers.get('content-type'), /application\/json/)
})

test(
  'an unbuilt checkout says so, rather than 404ing like a routing mistake',
  { skip: isBuilt() && 'dist/ is present in this checkout' },
  async () => {
    const r = await GET('/')
    assert.equal(r.status, 501)
    const b = await r.json()
    assert.equal(b.error, 'not_built')
    assert.match(b.detail, /npm run build/)
  },
)

test(
  'a built checkout serves the shell for a client-side path',
  { skip: !isBuilt() && 'run `npm run build` to exercise this' },
  async () => {
    for (const p of ['/', '/some/client/route']) {
      const r = await GET(p)
      assert.equal(r.status, 200, p)
      assert.match(r.headers.get('content-type'), /text\/html/, p)
      assert.match(await r.text(), /<div id="root">/, p)
    }
  },
)

test(
  'hashed assets are cacheable for a year, the shell never is',
  { skip: !isBuilt() && 'run `npm run build` to exercise this' },
  async () => {
    // Vite fingerprints asset filenames, so pinning them is safe and a rebuild
    // changes the name. Pinning index.html would hand a returning visitor a
    // shell pointing at chunks that no longer exist.
    const shell = await (await GET('/')).text()
    const asset = shell.match(/\/assets\/[A-Za-z0-9._-]+\.js/)?.[0]
    assert.ok(asset, 'the shell references a built asset')

    const r = await GET(asset)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('cache-control') || '', /immutable/)
    assert.equal((await GET('/')).headers.get('cache-control'), null)
  },
)

test('each screen is titled with what it is and whose event it is', {
  skip: !isBuilt() && 'run `npm run build` to exercise this',
}, async () => {
  // The built shell says "community-agent", the software's name. A deployment's
  // tab should say what the reader runs instead — here, the example community.
  const scan = await (await GET('/scan')).text()
  assert.match(scan, /<title>Scanner · Riverside Makers<\/title>/)
  assert.doesNotMatch(scan, /<title>(buildathon|community-agent)/)
})
