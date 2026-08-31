import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as usesend from '../lib/mail/providers/usesend.js'

const headers = (o = {}) => ({ get: (k) => o[k.toLowerCase()] ?? null })
const reply = (status, body, hdrs = {}) => ({
  status,
  ok: status < 400,
  headers: headers(hdrs),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
})
const ctx = (fetchImpl, extra = {}) => ({ apiKey: 'us_test', fetchImpl, sleep: async () => {}, ...extra })
const msg = { to: ['a@b.c'], from: 'The Product Space <hello@theproductspace.org>', subject: 's', text: 't' }

// ── where it sends, and with what ────────────────────────────────────────────

test('posts to the hosted service when no base URL is configured', async () => {
  let url = null
  await usesend.send(msg, ctx(async (u) => { url = u; return reply(200, { emailId: 'e_1' }) }))
  assert.equal(url, 'https://app.usesend.com/api/v1/emails')
})

test('a self-hosted base URL is honoured, trailing slash and all', async () => {
  // A trailing slash yields `//api/v1/emails`, which some proxies answer with a
  // redirect that drops the Authorization header — a 401 that reads exactly
  // like a bad key and sends you looking in the wrong place.
  let url = null
  await usesend.send(msg, ctx(
    async (u) => { url = u; return reply(200, { emailId: 'e_1' }) },
    { baseUrl: 'https://mail.theproductspace.org/' },
  ))
  assert.equal(url, 'https://mail.theproductspace.org/api/v1/emails')
})

test('authenticates with a bearer token', async () => {
  let init = null
  await usesend.send(msg, ctx(async (_u, i) => { init = i; return reply(200, { emailId: 'e_1' }) }))
  assert.equal(init.headers.Authorization, 'Bearer us_test')
  assert.equal(init.headers['Content-Type'], 'application/json')
})

test('sends the fields useSend actually names', async () => {
  // camelCase replyTo, not Resend's reply_to. Getting this wrong is silent:
  // the schema ignores the unknown key and the reply address is simply absent.
  let body = null
  await usesend.send(
    { ...msg, replyTo: 'hello@theproductspace.org', cc: ['c@d.e'] },
    ctx(async (_u, i) => { body = JSON.parse(i.body); return reply(200, { emailId: 'e_1' }) }),
  )
  assert.equal(body.replyTo, 'hello@theproductspace.org')
  assert.deepEqual(body.to, ['a@b.c'])
  assert.deepEqual(body.cc, ['c@d.e'])
  assert.equal(body.from, 'The Product Space <hello@theproductspace.org>')
  assert.equal(body.subject, 's')
  assert.equal(body.text, 't')
  assert.ok(!('html' in body), 'an absent body part is omitted, not sent as null — the schema rejects a null')
})

test('a reply carries In-Reply-To and References', async () => {
  let body = null
  await usesend.send(
    { ...msg, subject: 'Re: hello', inReplyTo: '<abc@mail>', references: '<x@mail> <abc@mail>' },
    ctx(async (_u, i) => { body = JSON.parse(i.body); return reply(200, { emailId: 'e_9' }) }),
  )
  assert.equal(body.headers['In-Reply-To'], '<abc@mail>')
  assert.equal(body.headers.References, '<x@mail> <abc@mail>')
})

// ── what counts as sent ──────────────────────────────────────────────────────

test('the emailId it returns becomes our id', async () => {
  const res = await usesend.send(msg, ctx(async () => reply(200, { emailId: 'e_42' })))
  assert.equal(res.id, 'e_42')
})

test('a 200 with no emailId is a failure, not a send', async () => {
  // The ledger writes a row for anything we call sent, and that row is a
  // promise never to try again. An unconfirmed send must never earn one.
  await assert.rejects(
    () => usesend.send(msg, ctx(async () => reply(200, {}))),
    /returned no emailId/,
  )
})

// ── how it fails ─────────────────────────────────────────────────────────────

test('the error code and message are surfaced, not the raw blob', async () => {
  const err = { error: { code: 'BAD_REQUEST', message: 'Domain theproductspace.org is not verified' } }
  await assert.rejects(
    () => usesend.send(msg, ctx(async () => reply(400, err))),
    (e) => /BAD_REQUEST/.test(e.message) && /is not verified/.test(e.message),
  )
})

test('a bad key reports 401, not a generic failure', async () => {
  await assert.rejects(
    () => usesend.send(msg, ctx(async () => reply(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid API token' } }))),
    /401 UNAUTHORIZED: Invalid API token/,
  )
})

test('a quota throws at once instead of retrying', async () => {
  let calls = 0
  await assert.rejects(
    () => usesend.send(msg, ctx(async () => {
      calls += 1
      return reply(429, 'Daily sending limit reached')
    })),
    (e) => e.name === 'RateLimited' && e.scope === 'quota',
  )
  assert.equal(calls, 1, 'retrying a daily cap is what extends it')
})

test('a burst is waited out and the send then succeeds', async () => {
  let calls = 0
  const res = await usesend.send(msg, ctx(async () => {
    calls += 1
    return calls === 1 ? reply(429, 'too many requests', { 'retry-after': '1' }) : reply(200, { emailId: 'e_2' })
  }))
  assert.equal(res.id, 'e_2')
  assert.equal(calls, 2)
})

test('a 500 is retried', async () => {
  let calls = 0
  const res = await usesend.send(msg, ctx(async () => {
    calls += 1
    return calls < 3 ? reply(500, { error: { code: 'INTERNAL_SERVER_ERROR', message: 'x' } }) : reply(200, { emailId: 'e_3' })
  }))
  assert.equal(res.id, 'e_3')
  assert.equal(calls, 3)
})

// ── batches ──────────────────────────────────────────────────────────────────

test('a batch posts an array and maps each emailId positionally', async () => {
  let url = null
  let body = null
  const out = await usesend.sendBatch(
    [msg, { ...msg, to: ['d@e.f'] }],
    ctx(async (u, i) => { url = u; body = JSON.parse(i.body); return reply(200, { data: [{ emailId: 'e_1' }, { emailId: 'e_2' }] }) }),
  )
  assert.equal(url, 'https://app.usesend.com/api/v1/emails/batch')
  assert.ok(Array.isArray(body) && body.length === 2)
  assert.deepEqual(out.map((x) => x.id), ['e_1', 'e_2'])
})

test('a batch returning the wrong number of results confirms none of them', async () => {
  // Two messages, one id back. Positional mapping would hand the id to the
  // first and mark it sent; we cannot tell which it belongs to, so neither is
  // claimed and both come back for a re-run.
  const out = await usesend.sendBatch(
    [msg, { ...msg, to: ['d@e.f'] }],
    ctx(async () => reply(200, { data: [{ emailId: 'e_1' }] })),
  )
  assert.deepEqual(out.map((x) => x.id), [null, null])
})

test('a batch is split at the documented ceiling of 100', async () => {
  // Above 100 the API rejects the whole request rather than truncating, so
  // getting this wrong loses the entire send, not the tail of it.
  const sizes = []
  const out = await usesend.sendBatch(
    Array.from({ length: 250 }, (_, i) => ({ ...msg, to: [`p${i}@b.c`] })),
    ctx(async (_u, i) => {
      const chunk = JSON.parse(i.body)
      sizes.push(chunk.length)
      return reply(200, { data: chunk.map((_, j) => ({ emailId: `e_${sizes.length}_${j}` })) })
    }),
  )
  assert.deepEqual(sizes, [100, 100, 50])
  assert.equal(out.length, 250)
  assert.ok(out.every((x) => x.id))
})
