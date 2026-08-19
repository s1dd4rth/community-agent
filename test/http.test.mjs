// The HTTP layer. Mostly about who is refused.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'
// The EXAMPLE config, never the operator's own: hackathon.config.js is
// gitignored, so a suite that reads it goes red on a fresh clone — which
// teaches a new contributor that red is normal. ||= so a developer or CI
// can still point this somewhere else.
process.env.HACKATHON_CONFIG ||= 'hackathon.config.example.js'
process.env.ADMIN_TOKEN = 'admin-token-for-tests-0000000000'
const { handle } = await import('../lib/http/app.js')

const req = (path, { method = 'GET', token, body } = {}) =>
  new Request('http://x' + path, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

test('an unknown route is a clean 404, not a crash', async () => {
  const r = await handle(req('/api/nope'))
  assert.equal(r.status, 404)
})

test('scanning refuses anyone without a credential', async () => {
  _setDbForTests(() => Promise.resolve([]))
  for (const p of ['/api/scan/config', '/api/scan/search?q=ab', '/api/scan/lookup?c=X']) {
    assert.equal((await handle(req(p))).status, 401, p)
  }
  assert.equal((await handle(req('/api/scan', { method: 'POST', body: { scans: [{}] } }))).status, 401)
  _resetForTests()
})

test('a station token cannot read the ops dashboard', async () => {
  // Volunteers hold station tokens on their own phones for two days. The whole
  // point of separating the credentials is that one cannot become the other.
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from stations')) return Promise.resolve([{ id: 1, name: 'Gate', allowed_kinds: [], active: true }])
    return Promise.resolve([])
  })
  assert.equal((await handle(req('/api/ops', { token: 'station-token' }))).status, 401)
  assert.equal((await handle(req('/api/scan/config', { token: 'station-token' }))).status, 200)
  _resetForTests()
})

test('a station only sees the kinds it may record', async () => {
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from stations')) return Promise.resolve([{ id: 1, name: 'Lunch', allowed_kinds: ['lunch_d1'], active: true }])
    return Promise.resolve([])
  })
  const d = await (await handle(req('/api/scan/config', { token: 'x' }))).json()
  assert.deepEqual(d.kinds.map((k) => k.id), ['lunch_d1'])
  // The scanner renders guidance from this, so it must arrive with the config.
  assert.ok(d.guidance.missing_prerequisite.length > 20)
  _resetForTests()
})

test('a revoked station is refused', async () => {
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from stations')) return Promise.resolve([{ id: 1, name: 'Old', allowed_kinds: [], active: false }])
    return Promise.resolve([])
  })
  assert.equal((await handle(req('/api/scan/config', { token: 'revoked' }))).status, 401)
  _resetForTests()
})

test('an oversized batch is refused rather than timing out', async () => {
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from stations')) return Promise.resolve([{ id: 1, name: 'G', allowed_kinds: [], active: true }])
    return Promise.resolve([])
  })
  const scans = Array.from({ length: 201 }, (_, i) => ({ code: 'X' + i, kind: 'checkin' }))
  const r = await handle(req('/api/scan', { method: 'POST', token: 't', body: { scans } }))
  assert.equal(r.status, 400)
  assert.equal((await r.json()).error, 'batch_too_large')
  _resetForTests()
})

// The scanner used to be a self-contained HTML file with no external script or
// stylesheet, so this asserted exactly that. It is a route in the web app now,
// and asserting "no <script src>" of a built SPA shell would be asserting the
// opposite of how it works.
//
// What still has to be true is that /scan answers at all — a volunteer typing
// it must never get a 404 — and that whatever answers is HTML. The behaviour
// that mattered underneath, the offline queue, is covered directly by the
// scanQueue tests rather than by grepping a page for the word localStorage.
// NOTE THE COST OF THE MOVE: /scan now needs a build. `git clone && npm start`
// used to give you a working scanner; it gives you a 501 telling you to build.
// That is a real change in what it takes to stand this up in a hurry, and it is
// asserted here rather than discovered at a venue.
test('/scan and /ops answer with a page once the app is built', async () => {
  const { isBuilt } = await import('../lib/http/spa.js')
  for (const path of ['/scan', '/ops']) {
  const r = await handle(req(path))
  if (isBuilt()) {
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type'), /text\/html/)
  } else {
    assert.equal(r.status, 501, `an unbuilt checkout has no ${path}`)
    assert.match((await r.json()).detail, /npm run build/)
  }
  }
})

test('a judge cannot record scans, and a station cannot score', async () => {
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from stations')) return Promise.resolve([])
    if (q.includes('from judges')) return Promise.resolve([{ id: 1, name: 'J', panel: null, active: true }])
    return Promise.resolve([])
  })
  assert.equal((await handle(req('/api/scan/config', { token: 'judge-code' }))).status, 401)
  assert.equal((await handle(req('/api/judge', { token: 'judge-code' }))).status, 200)
  _resetForTests()
})

// This used to grep the ops HTML for a <title> and the word Authorization. The
// page is a route in the web app now, so both would be asserting the internals
// of a built bundle. The property underneath is what matters and is unchanged:
// the SCREEN is public, and everything it shows comes from an endpoint that is
// not. Gating the HTML too would only mean a second login on a laptop somebody
// is trying to leave open on a table.
test('the ops screen is reachable without a credential, and its data is not', async () => {
  const { handle } = await import('../lib/http/app.js')
  const { isBuilt } = await import('../lib/http/spa.js')

  const page = await handle(new Request('http://x/ops'))
  if (isBuilt()) {
    assert.equal(page.status, 200, 'no token needed to open the screen')
    assert.match(page.headers.get('content-type'), /text\/html/)
  } else {
    assert.equal(page.status, 501, 'an unbuilt checkout has no ops screen')
  }

  const data = await handle(new Request('http://x/api/ops'))
  assert.equal(data.status, 401, 'the numbers behind it still need a token')
})

test('/api/ops refuses without a credential', async () => {
  const { handle } = await import('../lib/http/app.js')
  const res = await handle(new Request('http://x/api/ops'))
  assert.equal(res.status, 401)
})

test('the signing fingerprint is public and reveals no key', async () => {
  const before = process.env.BADGE_SECRET
  process.env.BADGE_SECRET = 'a-badge-secret-of-sufficient-length'
  try {
    const { handle } = await import('../lib/http/app.js')
    const res = await handle(new Request('http://x/api/signing-key'))
    assert.equal(res.status, 200)
    const d = await res.json()
    assert.equal(d.configured, true)
    assert.equal(typeof d.fingerprint, 'string')
    assert.ok(!process.env.BADGE_SECRET.includes(d.fingerprint))
  } finally {
    if (before === undefined) delete process.env.BADGE_SECRET
    else process.env.BADGE_SECRET = before
  }
})

test('every link linkFor generates has a page behind it', async () => {
  // The regression that prompted this: linkFor produced /feedback?c=…&s=… and
  // nothing served /feedback, so every invitation would have 404'd. Asserting
  // the two halves agree, rather than trusting that they do.
  const before = process.env.BADGE_SECRET
  process.env.BADGE_SECRET = 'a-badge-secret-of-sufficient-length'
  try {
    const { linkFor } = await import('../lib/feedback.js')
    const { handle } = await import('../lib/http/app.js')
    const { isBuilt } = await import('../lib/http/spa.js')
    const url = new URL(linkFor('http://x', 'P-0001'))
    const res = await handle(new Request('http://x' + url.pathname + url.search))
    // The title used to be asserted here, when /feedback was a hand-written
    // page. It is a client-side route now, so the shell is what comes back and
    // the browser decides which page renders. The property that mattered is
    // unchanged and is the one being checked: the path linkFor generates is
    // SERVED rather than 404ing.
    if (isBuilt()) {
      assert.equal(res.status, 200, `${url.pathname} is not served`)
      assert.match(res.headers.get('content-type'), /text\/html/)
    } else {
      assert.notEqual(res.status, 404, `${url.pathname} must never 404`)
    }
  } finally {
    if (before === undefined) delete process.env.BADGE_SECRET
    else process.env.BADGE_SECRET = before
  }
})

test('the feedback summary screen is served and needs a token for its data', async () => {
  const { handle } = await import('../lib/http/app.js')
  const { isBuilt } = await import('../lib/http/spa.js')
  const page = await handle(new Request('http://x/feedback/summary'))
  // Same split as every other screen since they moved into the app: the page
  // needs a build, the data needs a token, and those are different failures.
  assert.equal(page.status, isBuilt() ? 200 : 501)
  assert.equal((await handle(new Request('http://x/api/feedback/summary'))).status, 401)
})
