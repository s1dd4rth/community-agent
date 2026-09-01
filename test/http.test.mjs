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
const { isHead, route, json } = await import('../lib/http/router.js')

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

// ── HEAD ─────────────────────────────────────────────────────────────────────

test('HEAD is answered the way GET is answered', async () => {
  // Every path here used to answer HEAD with 404: nothing matched on the method
  // and no fallback claimed it. Invisible from a browser, which only sends GET,
  // and the default for uptime monitors, link checkers and crawlers deciding
  // whether a URL is worth fetching.
  for (const p of ['/api/signing-key', '/definitely-not-a-route']) {
    const g = await handle(req(p))
    const h = await handle(req(p, { method: 'HEAD' }))
    assert.equal(h.status, g.status, `${p}: HEAD must mirror GET`)
    assert.equal((await h.text()).length, 0, `${p}: HEAD must carry no body`)
  }
})

test('a HEAD keeps the headers a GET would have sent', async () => {
  // The point of a HEAD is the headers. Returning the right status with the
  // wrong content-type would satisfy a naive test and nothing else.
  const g = await handle(req('/api/signing-key'))
  const h = await handle(req('/api/signing-key', { method: 'HEAD' }))
  // The status is asserted here too, and not because it is also checked above.
  // Without it this test passed against the broken router: a 404 and a 200 both
  // answer application/json, so comparing only the content-type was true either
  // way. A test that cannot fail is worse than no test, because it is counted.
  assert.equal(h.status, 200)
  assert.equal(h.headers.get('content-type'), g.headers.get('content-type'))
})

test('the internal HEAD marker never reaches a client', async () => {
  // A HEAD is served by running the GET path and remembering the request it
  // made, so a handler that must not count a monitor's ping can tell. Nothing
  // about that should be visible from outside.
  const h = await handle(req('/api/signing-key', { method: 'HEAD' }))
  assert.ok(!h.headers.has('x-head-request'))
})

test('A CLIENT CANNOT CLAIM TO BE A HEAD BY SETTING A HEADER', async () => {
  // isHead() used to read `x-head-request` off the incoming request, which
  // meant anybody could send that header on an ordinary GET and be treated as
  // a monitor — opting themselves out of whatever the flag is used to skip.
  // It is in-process identity now, and a header cannot reach it.
  const spoofed = new Request('http://x/api/signing-key', {
    method: 'GET',
    headers: { 'x-head-request': '1' },
  })
  assert.equal(isHead(spoofed), false, 'a header must not make a request look synthetic')

  // And the real thing still answers true, or the flag would be useless.
  let sawSynthetic = null
  route('GET', '/__head_probe', (request) => { sawSynthetic = isHead(request); return json({ ok: true }) })
  await handle(req('/__head_probe'))
  assert.equal(sawSynthetic, false, 'a genuine GET is not a HEAD')
  await handle(req('/__head_probe', { method: 'HEAD' }))
  assert.equal(sawSynthetic, true, 'the GET synthesised for a HEAD is recognised')
})

// ── credentials ──────────────────────────────────────────────────────────────

test('a wrong token is refused even when the event tables do not exist', async () => {
  // principal() checks the admin token, then looks up station and judge
  // credentials — against tables that only exist for an event being run.
  // bin/setup.mjs will not create them without an event config, so on a
  // site-only deployment those lookups threw and every wrong token became a
  // 500. A bad token is a 401.
  _setDbForTests(() => { throw new Error('relation "stations" does not exist') })
  try {
    const r = await handle(req('/api/ops', { token: 'not-the-admin-token' }))
    assert.equal(r.status, 401, 'a bad token is unauthorized, not a server fault')
  } finally { _resetForTests() }
})

test('a database that is genuinely down still refuses rather than admitting', async () => {
  // Failing CLOSED is the only safe direction: a credential we cannot confirm
  // is one we do not honour. The opposite mistake grants access during an
  // outage, which is when nobody is watching.
  _setDbForTests(() => { throw new Error('connection terminated unexpectedly') })
  try {
    const r = await handle(req('/api/ops', { token: 'some-station-token' }))
    assert.equal(r.status, 401)
  } finally { _resetForTests() }
})

test('and the admin token still works, since it never touches the database', async () => {
  _setDbForTests(() => { throw new Error('relation "stations" does not exist') })
  try {
    const r = await handle(req('/api/ops', { token: process.env.ADMIN_TOKEN }))
    assert.notEqual(r.status, 401, 'the admin check is a string compare, not a query')
  } finally { _resetForTests() }
})
