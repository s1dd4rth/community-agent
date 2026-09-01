// Leaving the list.
//
// Two properties matter more than the rest: a link cannot be forged to remove
// somebody else, and a machine following links in an inbox cannot remove
// anybody at all.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { unsubscribeUrl, verifyUnsubscribe, unsubscribeHeaders, canSign } from '../lib/unsubscribe.js'
import { optedOut } from '../lib/optouts.js'

process.env.BADGE_SECRET = 'a-test-signing-key-long-enough-to-pass'
process.env.HACKATHON_CONFIG = 'hackathon.config.example.js'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')

const SITE = 'https://example.org'
const WHO = 'asha@example.org'
let pg

before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureSchema()
})

beforeEach(async () => { await pg.query('delete from mail_optouts') })

const link = () => unsubscribeUrl(WHO, SITE)
const params = (u) => new URL(u).search

// ── the signature ────────────────────────────────────────────────────────────

test('a link round-trips to the address it was made for', () => {
  const u = new URL(link())
  assert.equal(verifyUnsubscribe({ e: u.searchParams.get('e'), s: u.searchParams.get('s') }), WHO)
})

test('YOU CANNOT UNSUBSCRIBE SOMEBODY ELSE BY EDITING THE URL', () => {
  // Without a signature, anybody who saw one of these links could work out the
  // shape and quietly remove people from a community's mail, with no account
  // and no trace.
  const u = new URL(link())
  const someoneElse = Buffer.from('bala@example.org').toString('base64url')
  assert.equal(verifyUnsubscribe({ e: someoneElse, s: u.searchParams.get('s') }), null)
})

test('a truncated or absent signature is refused', () => {
  const u = new URL(link())
  const e = u.searchParams.get('e'); const s = u.searchParams.get('s')
  assert.equal(verifyUnsubscribe({ e, s: s.slice(0, 8) }), null)
  assert.equal(verifyUnsubscribe({ e, s: '' }), null)
  assert.equal(verifyUnsubscribe({ e, s: undefined }), null)
  assert.equal(verifyUnsubscribe({ e: 'not base64!!', s }), null)
})

test('the address is not sitting in the link in plain text', () => {
  assert.ok(!link().includes(WHO), 'base64url, so it does not read as an address at a glance')
  assert.ok(!link().includes('@'))
})

// ── the headers ──────────────────────────────────────────────────────────────

test('one-click headers are the pair, not just the link', () => {
  // List-Unsubscribe alone gets a link buried in the headers. The -Post header
  // is what makes Gmail and Apple Mail show the button people actually press —
  // and the alternative one-click button they have is "mark as spam".
  const h = unsubscribeHeaders(WHO, SITE, 'hello@example.org')
  assert.match(h['List-Unsubscribe'], /^<https:\/\/example\.org\/unsubscribe\?/)
  assert.match(h['List-Unsubscribe'], /<mailto:hello@example\.org\?subject=unsubscribe>/)
  assert.equal(h['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
})

test('with no signing key there is no link, rather than an unsigned one', () => {
  const key = process.env.BADGE_SECRET
  process.env.BADGE_SECRET = ''
  try {
    assert.equal(canSign(), false)
    assert.equal(unsubscribeUrl(WHO, SITE), null)
    assert.equal(unsubscribeHeaders(WHO, SITE, 'x@y.z'), null)
  } finally { process.env.BADGE_SECRET = key }
})

// ── the route ────────────────────────────────────────────────────────────────

test('A GET DOES NOT UNSUBSCRIBE ANYBODY', async () => {
  // The load-bearing one. Mail gateways and link previewers fetch every URL in
  // every message before a human sees it. A GET that acted would let those
  // scanners silently remove people who never clicked.
  const r = await handle(new Request(SITE + '/unsubscribe' + params(link())))
  assert.equal(r.status, 200)
  const body = await r.text()
  assert.match(body, /Leave the list\?/)
  assert.match(body, /<form method="post"/)
  assert.equal((await optedOut()).size, 0, 'nothing was recorded')
})

test('the POST records it, and says so', async () => {
  const r = await handle(new Request(SITE + '/unsubscribe' + params(link()), { method: 'POST' }))
  assert.equal(r.status, 200)
  assert.match(await r.text(), /Done/)
  assert.ok((await optedOut()).has(WHO))
})

test('a one-click POST from a mail client is honoured immediately', async () => {
  // RFC 8058. Sent only when a person presses the button in their client.
  const r = await handle(new Request(SITE + '/unsubscribe' + params(link()), {
    method: 'POST',
    body: 'List-Unsubscribe=One-Click',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  }))
  assert.equal(r.status, 200)
  assert.equal(await r.text(), 'OK', 'a client wants a bare 200, not a web page')
  assert.ok((await optedOut()).has(WHO))
})

test('a forged POST removes nobody', async () => {
  const bad = `?e=${Buffer.from('victim@example.org').toString('base64url')}&s=deadbeefdeadbeef`
  const r = await handle(new Request(SITE + '/unsubscribe' + bad, { method: 'POST' }))
  assert.match(await r.text(), /did not work/)
  assert.equal((await optedOut()).size, 0)
})

test('the page keeps the fact of unsubscribing away from third parties', async () => {
  // The address is in the URL, so: not indexed, no referrer, and none of the
  // analytics script every other page carries.
  const body = await (await handle(new Request(SITE + '/unsubscribe' + params(link())))).text()
  assert.match(body, /name="robots" content="noindex,nofollow"/)
  assert.match(body, /name="referrer" content="no-referrer"/)
  assert.doesNotMatch(body, /_vercel\/insights/, 'leaving a list should not be measured')
})

test('NO CACHE KEEPS A COPY OF WHO UNSUBSCRIBED', async () => {
  // noindex keeps this out of a search engine and no-referrer keeps the address
  // off the next site; neither says anything about the shared proxy in between.
  // A 200 HTML response with somebody's address in the body and in the URL is
  // exactly what a corporate gateway stores, and then "who left the list" sits
  // in a file belonging to somebody else.
  const get = await handle(new Request(SITE + '/unsubscribe' + params(link())))
  assert.match(get.headers.get('cache-control') || '', /no-store/)

  // The one-click reply too. It is a bare 200 a mail client asked for, and it
  // still confirms an address by existing.
  const oneClick = await handle(new Request(SITE + '/unsubscribe' + params(link()), {
    method: 'POST',
    body: 'List-Unsubscribe=One-Click',
  }))
  assert.equal(oneClick.status, 200)
  assert.match(oneClick.headers.get('cache-control') || '', /no-store/)
})

test('unsubscribing twice is not an error', async () => {
  for (let i = 0; i < 2; i++) await handle(new Request(SITE + '/unsubscribe' + params(link()), { method: 'POST' }))
  assert.equal((await optedOut()).size, 1)
})

test('the confirmation names the community from config, not from source', async () => {
  // It used to say "Riverside Makers" in prose. A platform that ships one
  // community's name in its unsubscribe page cannot be deployed by anybody
  // else without editing it first, and the person who notices is a stranger
  // reading somebody else's name on their own unsubscribe confirmation.
  const r = await handle(new Request(SITE + '/unsubscribe' + params(link()), { method: 'POST' }))
  const body = await r.text()
  const { default: cfg } = await import('../hackathon.config.example.js')
  assert.match(body, new RegExp(cfg.site.name), 'it should name whatever community this is')
  assert.match(body, /announcements from/)
})
