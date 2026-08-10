import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RateLimited, retryAt, classify } from '../lib/mail/limits.js'
import * as resend from '../lib/mail/providers/resend.js'

const NOW = Date.UTC(2026, 7, 10, 8, 47, 0)
const headers = (o) => ({ get: (k) => o[k.toLowerCase()] ?? null })

// ── reading when we may try again ────────────────────────────────────────────

test('reads Retry-After given in seconds', () => {
  assert.equal(retryAt(headers({ 'retry-after': '30' }), '', NOW).getTime(), NOW + 30_000)
})

test('reads Retry-After given as a date', () => {
  const when = retryAt(headers({ 'retry-after': 'Mon, 10 Aug 2026 09:24:05 GMT' }), '', NOW)
  assert.equal(when.toISOString(), '2026-08-10T09:24:05.000Z')
})

test('reads the timestamp out of the message body when there is no header', () => {
  // Gmail puts it here and nowhere else — the exact string that cost an
  // afternoon: "User-rate limit exceeded. Retry after 2026-08-10T09:24:05.798Z"
  const body = 'User-rate limit exceeded.  Retry after 2026-08-10T09:24:05.798Z (Mail sending)'
  assert.equal(retryAt(headers({}), body, NOW).toISOString(), '2026-08-10T09:24:05.798Z')
})

test('returns null when nothing says', () => {
  assert.equal(retryAt(headers({}), 'slow down', NOW), null)
})

// ── burst or quota ───────────────────────────────────────────────────────────

test('a wait of seconds is a burst', () => {
  assert.equal(classify(new Date(NOW + 2_000), '', NOW), 'burst')
})

test('a wait of half an hour is a quota whatever it is called', () => {
  assert.equal(classify(new Date(NOW + 30 * 60_000), 'slow down', NOW), 'quota')
})

test('wording alone is enough when no time is given', () => {
  assert.equal(classify(null, 'User-rate limit exceeded.', NOW), 'quota')
  assert.equal(classify(null, 'Daily sending limit reached', NOW), 'quota')
})

test('an unexplained 429 is assumed to be a burst', () => {
  // Wrong-way-round matters: a burst mistaken for a quota costs a pause, a
  // quota mistaken for a burst costs the day.
  assert.equal(classify(null, 'too many requests', NOW), 'burst')
})

test('a quota error says nothing further was sent, and when it lifts', () => {
  const e = new RateLimited('quota', new Date('2026-08-10T09:24:05.798Z'))
  assert.match(e.message, /Nothing further was sent/)
  assert.match(e.message, /2026-08-10T09:24:05\.798Z/)
})

// ── the provider ─────────────────────────────────────────────────────────────

const reply = (status, body, hdrs = {}) => ({
  status,
  ok: status < 400,
  headers: headers(hdrs),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
})

test('a quota throws at once instead of retrying', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return reply(429, 'User-rate limit exceeded.  Retry after 2126-08-10T09:24:05.798Z (Mail sending)')
  }
  await assert.rejects(
    () => resend.send({ to: ['a@b.c'], subject: 's', text: 't' }, { apiKey: 'k', fetchImpl, sleep: async () => {} }),
    (e) => e.name === 'RateLimited' && e.scope === 'quota',
  )
  assert.equal(calls, 1, 'a daily cap must not be retried — retrying is what extends it')
})

test('a burst is waited out and the send then succeeds', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return calls === 1 ? reply(429, 'too many requests', { 'retry-after': '1' }) : reply(200, { id: 'em_1' })
  }
  const res = await resend.send({ to: ['a@b.c'], subject: 's', text: 't' },
    { apiKey: 'k', fetchImpl, sleep: async () => {} })
  assert.equal(res.id, 'em_1')
  assert.equal(calls, 2)
})

test('a 200 with no id is a failure, not a send', async () => {
  const fetchImpl = async () => reply(200, {})
  await assert.rejects(
    () => resend.send({ to: ['a@b.c'], subject: 's', text: 't' }, { apiKey: 'k', fetchImpl, sleep: async () => {} }),
    /returned no id/,
  )
})

test('a batch returning the wrong number of results confirms none of them', async () => {
  // Two messages, one id back. Positional mapping would hand the id to the
  // first and silently mark it sent; we cannot tell which it belongs to, so
  // neither is claimed.
  const fetchImpl = async () => reply(200, { data: [{ id: 'em_1' }] })
  const out = await resend.sendBatch(
    [{ to: ['a@b.c'], subject: 's', text: 't' }, { to: ['d@e.f'], subject: 's', text: 't' }],
    { apiKey: 'k', fetchImpl, sleep: async () => {} },
  )
  assert.equal(out.length, 2)
  assert.deepEqual(out.map((x) => x.id), [null, null])
})

test('a reply carries In-Reply-To and References', async () => {
  let seen = null
  const fetchImpl = async (_url, init) => { seen = JSON.parse(init.body); return reply(200, { id: 'em_9' }) }
  await resend.send(
    { to: ['a@b.c'], subject: 'Re: hello', text: 't', inReplyTo: '<abc@mail>', references: '<x@mail> <abc@mail>' },
    { apiKey: 'k', fetchImpl, sleep: async () => {} },
  )
  assert.equal(seen.headers['In-Reply-To'], '<abc@mail>')
  assert.equal(seen.headers.References, '<x@mail> <abc@mail>')
})
