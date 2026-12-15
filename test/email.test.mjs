import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shape, deliverable } from '../lib/email.js'
import { checkEmail, COMMON } from '../lib/email-check.js'

// The near-miss behaviour these tests cover now lives in checkEmail.
const suggest = (e, o) => checkEmail(e, o).suggestion ?? null

const withMx = { resolveMx: async () => [{ exchange: 'mx.test', priority: 10 }] }
const noMxButA = { resolveMx: async () => [], resolve4: async () => ['1.2.3.4'] }
const nothing = {
  resolveMx: async () => { const e = new Error('x'); e.code = 'ENOTFOUND'; throw e },
  resolve4: async () => { const e = new Error('x'); e.code = 'ENOTFOUND'; throw e },
}

test('shape accepts the addresses people really have', () => {
  // Rejecting a valid address is the worse failure. It loses somebody quietly
  // and they never tell you, where a typo bounces and is visible.
  for (const e of [
    'a@b.co', 'first.last@example.com', 'first.last+tag@sub.example.co.uk',
    "o'brien@example.com", 'user_name@example-host.com', 'x@e.museum',
  ]) assert.ok(shape(e), `rejected a valid address: ${e}`)
})

test('shape rejects what cannot be an address', () => {
  for (const e of [
    '', 'no-at', 'a@@b.com', 'a b@c.com', 'a@b', 'a@b..com', '.a@b.com', 'a.@b.com',
    'a@-b.com', 'a@b-.com', 'a@b.c', null, undefined,
    `${'x'.repeat(65)}@b.com`, `a@${'y'.repeat(250)}.com`,
  ]) assert.ok(!shape(e), `accepted an impossible address: ${JSON.stringify(e)}`)
})

test('surrounding whitespace is trimmed, not rejected', () => {
  // A trailing space is a paste artifact, not a wrong address. Refusing it
  // would be the failure this whole module exists to avoid, and the handler
  // trims before storing anyway.
  assert.ok(shape('  a@b.com '))
  assert.ok(shape('\ta@b.com\n'))
})

test('a near miss on a known domain is caught', () => {
  // These are the addresses that cause the actual trouble. They pass any regex
  // and bounce days later, by which time nobody is thinking about the event.
  assert.equal(suggest('asha@gmial.com'), 'asha@gmail.com')
  assert.equal(suggest('asha@gmai.com'), 'asha@gmail.com')
  assert.equal(suggest('x@yahooo.com'), 'x@yahoo.com')
  assert.equal(suggest('x@hotmial.com'), 'x@hotmail.com')
  assert.equal(suggest('x@rediffmial.com'), 'x@rediffmail.com')
  assert.equal(suggest('x@outlok.com'), 'x@outlook.com')
})

test('it never guesses at a domain it does not know', () => {
  // A company address is not a typo. Suggesting one would be worse than silence
  // because it has no idea what that company's domain should be.
  for (const e of ['a@gmail.com', 'a@kissflow.com', 'a@zoho.com', 'a@example.org',
    'a@equalexperts.com', 'a@zeda.io']) {
    assert.equal(suggest(e), null, `invented a correction for ${e}`)
  }
  // A short domain two edits away is not close enough to be a guess worth making.
  assert.equal(suggest('a@mail.com'), null)
})

test('a domain with no mail exchanger is refused', async () => {
  assert.equal((await deliverable('a@nowhere.example', { resolver: nothing })).ok, false)
})

test('a domain with only an A record is accepted', async () => {
  // Mail falls back to the A record when there is no MX, which small
  // self-hosted domains still rely on. Refusing them would be wrong.
  const r = await deliverable('a@small.example', { resolver: noMxButA })
  assert.equal(r.ok, true)
  assert.equal(r.reason, 'a_record')
})

test('IT FAILS OPEN, ALWAYS', async () => {
  // The rule that matters. A resolver timing out, rate limiting or having a bad
  // minute must never cost somebody their seat: this is a check on the address,
  // not a gate on the person.
  const boom = (code) => ({
    resolveMx: async () => { const e = new Error('x'); e.code = code; throw e },
    resolve4: async () => { const e = new Error('x'); e.code = code; throw e },
  })
  for (const code of ['ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED', 'EREFUSED']) {
    assert.equal((await deliverable('a@b.com', { resolver: boom(code) })).ok, true, code)
  }
  const hangs = { resolveMx: () => new Promise(() => {}), resolve4: () => new Promise(() => {}) }
  const r = await deliverable('a@b.com', { resolver: hangs, timeoutMs: 60 })
  assert.equal(r.ok, true)
  assert.equal(r.reason, 'timeout')
  // A resolver that throws something unexpected is still not the person's fault.
  assert.equal((await deliverable('a@b.com', { resolver: { resolveMx() { throw new TypeError('nope') } } })).ok, true)
})

test('a working domain passes', async () => {
  assert.equal((await deliverable('a@b.com', { resolver: withMx })).ok, true)
})

test('BOTH LOOKUPS SHARE ONE DEADLINE, so the ceiling is the number given', async () => {
  // They run in sequence. A timeout applied per lookup made the real ceiling
  // twice what the argument names — 5s from a timeoutMs of 2500, on a request
  // somebody is waiting on.
  // The MX lookup has to SUCCEED slowly for the doubling to show. If it times
  // out, deliverable returns there and the second lookup never runs — which is
  // why a naive version of this test passes against the bug.
  const slowThenHang = {
    resolveMx: () => new Promise((r) => setTimeout(() => r([]), 100)),
    resolve4: () => new Promise(() => {}),
  }
  const started = Date.now()
  const r = await deliverable('a@b.com', { resolver: slowThenHang, timeoutMs: 150 })
  const took = Date.now() - started
  assert.equal(r.reason, 'timeout')
  // Per-lookup timeouts would spend 100ms and then a fresh 150ms.
  assert.ok(took < 200, `both lookups should share the 150ms budget, took ${took}ms`)
})

test('a settled lookup leaves no timer holding the process open', async () => {
  // The timer used to be left running, so every call kept the event loop alive
  // for the rest of the timeout. Invisible here — the resolver is stubbed and
  // returns at once — and the reason a one-shot script sat idle after finishing.
  // Node's own handle count is the only honest witness.
  const before = process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length
  for (let i = 0; i < 5; i++) await deliverable('a@b.com', { resolver: withMx, timeoutMs: 30_000 })
  const after = process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length
  assert.equal(after, before, 'each call should clear its own timeout')
})

// ── whose providers ──────────────────────────────────────────────────────────

test('the domain list can be replaced by a community with other providers', () => {
  // The built-in list is one community's demographics. An adopter whose cohort
  // is on naver.com gets no help from it and, worse, could see their own
  // provider "corrected" into somebody else's.
  const domains = ['naver.com', 'daum.net']
  assert.equal(suggest('a@navor.com', { domains }), 'a@naver.com')
  // gmail.com is not in THIS list, so nothing is suggested for a near miss on it.
  assert.equal(suggest('a@gmial.com', { domains }), null)
})

test('an empty list suggests nothing rather than falling back to the default', () => {
  // A deliberate way to switch the guess off. Falling back here would mean an
  // operator who wrote `emailDomains: []` still got suggestions they had asked
  // not to have.
  assert.equal(suggest('a@gmial.com', { domains: [] }), null)
})

test('the default is still the default when nothing is passed', () => {
  assert.equal(suggest('a@gmial.com'), 'a@gmail.com')
  assert.ok(COMMON.includes('gmail.com'))
})
