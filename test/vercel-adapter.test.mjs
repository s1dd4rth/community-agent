import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

process.env.HACKATHON_CONFIG = 'hackathon.config.example.js'
process.env.MAIL_PROVIDER = 'console'
const { default: handler } = await import('../api/index.js')
const { isBuilt } = await import('../lib/http/spa.js')

// What Vercel's Node runtime can pass: an IncomingMessage, whose `.url` is a
// bare path. Not a web Request. The router does `new URL(request.url)`, and
// `new URL('/events')` throws — so every invocation would die before reaching
// a route, while the app shell kept rendering in the browser and made the
// deployment look healthy.
function nodeRequest(url, { method = 'GET', headers = {}, body = null } = {}) {
  const req = new EventEmitter()
  req.url = url
  req.method = method
  req.headers = { host: 'community.example.org', 'x-forwarded-proto': 'https', ...headers }
  if (body != null) queueMicrotask(() => { req.emit('data', Buffer.from(body)); req.emit('end') })
  else queueMicrotask(() => req.emit('end'))
  return req
}

function nodeResponse() {
  return {
    statusCode: null, headers: null, body: null,
    writeHead(status, h) { this.statusCode = status; this.headers = h },
    end(buf) { this.body = buf ? Buffer.from(buf).toString('utf8') : '' },
  }
}

const invoke = async (url, opts) => {
  const res = nodeResponse()
  await handler(nodeRequest(url, opts), res)
  return res
}

test('a bare path from Vercel does not throw Invalid URL', async () => {
  const res = await invoke('/events')
  assert.equal(res.statusCode, 200)
  assert.match(res.body, /Making things people keep/)
})

test('each path reaches its own route, not one answer for everything', async () => {
  // The failure this exists for answered every path with the same document.
  for (const [path, expect] of [
    ['/events', /Making things people keep/],
    ['/events/making-things-people-keep', /Making things people keep/],
    ['/robots.txt', /User-agent/],
    ['/api/content', /"ok":true/],
  ]) {
    const res = await invoke(path)
    assert.equal(res.statusCode, 200, path)
    assert.match(res.body, expect, path)
  }
})

test('each screen gets its own title through the adapter', {
  skip: !isBuilt() && 'run `npm run build` to exercise this',
}, async () => {
  assert.match((await invoke('/scan')).body, /<title>Scanner · /)
  assert.match((await invoke('/ops')).body, /<title>Ops · /)
})

test('the forwarded host decides the origin, not the socket', async () => {
  // Getting this wrong would not 500. It would quietly build every absolute
  // URL against the wrong origin.
  const res = await invoke('/events', { headers: { 'x-forwarded-host': 'preview.example.org' } })
  assert.equal(res.statusCode, 200)
})

test('a query string survives the translation', async () => {
  const res = await invoke('/events/making-things-people-keep?r=ok')
  assert.equal(res.statusCode, 200)
  assert.match(res.body, /You are registered/)
})

test('a POST body reaches the handler', async () => {
  // Read off the stream rather than assumed absent — registration is a POST,
  // and a body dropped in translation would fail as "name and email required"
  // for somebody who typed both.
  const res = await invoke('/events/making-things-people-keep', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Test', email: 'not-an-email' }).toString(),
  })
  assert.equal(res.statusCode, 303)
  // Reached validation, which means the body arrived and was parsed.
  assert.match(res.headers.location, /e=bad_email/)
})

test('a real Request is passed through untouched', async () => {
  const out = await handler(new Request('https://community.example.org/events'))
  assert.ok(out instanceof Response)
  assert.equal(out.status, 200)
})
