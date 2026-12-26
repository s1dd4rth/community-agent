import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { _setResolverForTests } from '../lib/email.js'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { where, split, confirmRegistration } from '../lib/confirm.js'

process.env.COMMUNITY_CONFIG = 'community.config.example.js'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')

// Every domain resolves. What these tests exercise is the registration flow,
// not DNS, and without this each submission makes a real MX lookup.
//
// NOT for speed — measured, that lookup is about 18ms and invisible next to
// everything else this file does. It is for determinism: a suite that queries
// the internet fails on a train, fails in a sandbox with no resolver, and
// fails differently depending on whose DNS answers. Deliverability has its own
// tests, with a resolver injected per case.
_setResolverForTests({ resolveMx: async () => [{ exchange: 'mx.test', priority: 10 }] })
const { _resetLimitsForTests } = await import('../lib/http/routes/documents.js')

const SLUG = 'riverside-conf-27'
const ORIGIN = 'https://example.org'
const SITE = { name: 'Riverside Makers', url: ORIGIN }

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureSchema()
  await ensureMailModel()
})
beforeEach(() => _resetLimitsForTests())

const rows = async (q) => (await pg.query(q)).rows
const submit = (fields, ip) => handle(new Request(`${ORIGIN}/events/${SLUG}`, {
  method: 'POST',
  body: new URLSearchParams(fields),
  headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
}))

const EVENT = {
  slug: SLUG, title: 'Making things people keep', start: '2026-10-10', end: null,
  city: 'Your City', venue: null, time: null, attendance: 'offline',
}

test('the subject and body live in one file', () => {
  const { subject, text } = split('subject: Hello {{ x }}\nBody here.\n')
  assert.equal(subject, 'Hello {{ x }}')
  assert.equal(text, 'Body here.\n')
  assert.throws(() => split('no subject line\n'), /first line must be/)
})

test('where() says something true whatever is missing', () => {
  // "Venue: undefined" is the failure this replaces — and silence is worse,
  // because somebody told nothing about where to go assumes they missed it.
  assert.match(where({ ...EVENT, venue: 'The Old Library' }), /^It is at The Old Library, Your City\./)
  assert.match(where(EVENT), /in Your City\. We will confirm the exact venue/)
  assert.match(where({ ...EVENT, city: null }), /^We will confirm where before the day\./)
  assert.match(where({ ...EVENT, attendance: 'online' }), /online\. We will send the link/)
  assert.match(where({ ...EVENT, time: '18:00' }), /It starts at 18:00\./)
  for (const e of [EVENT, { ...EVENT, city: null }, { ...EVENT, attendance: 'online' }]) {
    assert.doesNotMatch(where(e), /undefined|null|NaN/)
  }
})

test('a confirmation reports only what the provider confirmed', async () => {
  const out = await confirmRegistration({ name: 'Rhea', email: 'rhea@example.org', event: EVENT, site: SITE })
  assert.equal(out.sent, true)
  assert.ok(out.id, 'sent is true only when there is an id to show for it')
})

// A real provider, answered by a stub. The console provider is never written
// to the ledger (it reaches nobody), so the "never twice" guarantee is tested
// against a provider that does.
async function withResend(fn) {
  const before = { p: process.env.MAIL_PROVIDER, k: process.env.RESEND_API_KEY, f: globalThis.fetch }
  process.env.MAIL_PROVIDER = 'resend'
  process.env.RESEND_API_KEY = 're_test'
  let n = 0
  globalThis.fetch = async () => {
    const json = { id: `em_${++n}` }
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  try { return await fn() } finally {
    process.env.MAIL_PROVIDER = before.p
    if (before.k === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = before.k
    globalThis.fetch = before.f
  }
}

test('nobody is confirmed twice, however often it is called', () => withResend(async () => {
  // The ledger's unique index is what makes this true rather than hoped for:
  // a retry after a timeout must not mail somebody a second time.
  const first = await confirmRegistration({ name: 'Rhea', email: 'rhea@example.org', event: EVENT, site: SITE })
  assert.equal(first.sent, true)
  const again = await confirmRegistration({ name: 'Rhea', email: 'RHEA@example.org', event: EVENT, site: SITE })
  assert.equal(again.sent, false)
  assert.equal(again.skipped, true)
  const [{ n }] = await rows("select count(*)::int as n from mail_sends where kind='registration-confirmation'")
  assert.equal(n, 1, 'one ledger row — matched case-insensitively')
}))

test('registering for a different event confirms again', async () => {
  const other = { ...EVENT, slug: 'what-testing-is-for', title: 'What testing is actually for' }
  const out = await confirmRegistration({ name: 'Rhea', email: 'rhea@example.org', event: other, site: SITE })
  assert.equal(out.sent, true, 'a different gathering is a different confirmation')
})

test('A FAILING MAIL PROVIDER DOES NOT COST SOMEBODY THEIR REGISTRATION', async () => {
  // The registration is the commitment; the email is a courtesy on top of it.
  // Somebody whose row is safely written must not be told to try again because
  // a provider was having a bad minute — they would register a second time,
  // and the only quantitative record this community has would double-count.
  const before = process.env.MAIL_PROVIDER
  process.env.MAIL_PROVIDER = 'resend'      // configured, but with no API key
  delete process.env.RESEND_API_KEY
  try {
    const r = await submit({ name: 'Vikram', email: 'vikram@example.org' }, '7.7.7.7')
    assert.equal(r.status, 303)
    assert.match(r.headers.get('location'), /r=ok/, 'the person is still told they are registered')
    const [row] = await rows("select name from registrations where email='vikram@example.org'")
    assert.equal(row.name, 'Vikram', 'and the row is there')
    // Nothing was written to the ledger, because nothing was sent.
    const [{ n }] = await rows("select count(*)::int as n from mail_sends where recipient_key like '%vikram%'")
    assert.equal(n, 0)
  } finally {
    process.env.MAIL_PROVIDER = before
  }
})

test('the page never promises an inbox it cannot vouch for', async () => {
  // The send may legitimately not have happened. "You are registered" is a
  // fact this side observed; "check your email" would not be.
  const page = await (await handle(new Request(`${ORIGIN}/events/${SLUG}?r=ok`))).text()
  assert.match(page, /You are registered/)
  assert.doesNotMatch(page, /check your (inbox|email)/i)
  assert.doesNotMatch(page, /we have (sent|emailed)/i)
})

test('a real submission records the row and the send together', () => withResend(async () => {
  const r = await submit({ name: 'Nila', email: 'nila@example.org' }, '6.6.6.6')
  assert.match(r.headers.get('location'), /r=ok/)
  const [reg] = await rows("select event_slug from registrations where email='nila@example.org'")
  assert.equal(reg.event_slug, SLUG)
  const [sent] = await rows(`select provider_id from mail_sends where recipient_key='${SLUG}:nila@example.org'`)
  assert.ok(sent.provider_id, 'a provider id, not an assumption')
}))
