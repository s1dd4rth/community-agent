import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { _setResolverForTests } from '../lib/email.js'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'

process.env.COMMUNITY_CONFIG = 'community.config.example.js'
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
beforeEach(() => _resetLimitsForTests())

const GET = (p) => handle(new Request(ORIGIN + p))
const submit = (fields, headers = {}) => {
  const body = new URLSearchParams(fields)
  return handle(new Request(`${ORIGIN}/events/${SLUG}`, {
    method: 'POST', body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
  }))
}
const rows = async (q) => (await pg.query(q)).rows

test('the form works without JavaScript at all', async () => {
  // The one control on the site where failure costs a person their seat. A
  // fetch() handler is one bundle error away from a button that looks fine and
  // does nothing; a form element cannot fail that way.
  const page = await (await GET(`/events/${SLUG}`)).text()
  assert.match(page, /<form class="register" method="post"/)
  assert.match(page, /name="email"/)
  assert.doesNotMatch(page, /<script(?![^>]*ld\+json)/, 'no JavaScript on the page at all')
})

test('a registration lands, and the browser is redirected away from the POST', async () => {
  const r = await submit({ name: 'Asha', email: 'asha@example.org' }, { 'x-forwarded-for': '1.1.1.1' })
  // POST-then-redirect: a rendered POST leaves the submission in history, and
  // the person who refreshes is usually the one who was not sure it worked.
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location'), /^\/events\/.*\?r=ok#register$/)

  const [row] = await rows("select name, email, event_slug from registrations where email='asha@example.org'")
  assert.equal(row.name, 'Asha')
  assert.equal(row.event_slug, SLUG)
})

test('the outcome is shown after the redirect', async () => {
  const page = await (await GET(`/events/${SLUG}?r=ok`)).text()
  assert.match(page, /You are registered/)
  assert.doesNotMatch(page, /<form class="register"/, 'the form is replaced, not repeated')
})

test('a second submission is not an error and not a second row', async () => {
  // Somebody who clicks twice has not done anything wrong and must not be told
  // they have.
  const r = await submit({ name: 'Asha', email: 'ASHA@example.org' }, { 'x-forwarded-for': '2.2.2.2' })
  assert.match(r.headers.get('location'), /r=already/)
  const [{ n }] = await rows("select count(*)::int as n from registrations where lower(email)='asha@example.org'")
  assert.equal(n, 1, 'still one row — matched case-insensitively')

  assert.match(await (await GET(`/events/${SLUG}?r=already`)).text(), /already registered/)
})

test('the honeypot is answered like a success, not like a failure', async () => {
  // Telling a bot which check it failed is how the next version of it stops
  // failing that check.
  const r = await submit({ name: 'Bot', email: 'bot@example.org', website: 'http://spam' }, { 'x-forwarded-for': '3.3.3.3' })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location'), /r=ok/)
  const [{ n }] = await rows("select count(*)::int as n from registrations where email='bot@example.org'")
  assert.equal(n, 0, 'nothing was recorded')
})

test('the honeypot is off-screen, never display:none', async () => {
  // Several bots skip anything display-none, so hiding it that way advertises
  // the trap.
  const page = await (await GET(`/events/${SLUG}`)).text()
  assert.match(page, /class="trap"/)
  assert.match(page, /\.trap\{position:absolute;left:-9999px/)
  assert.doesNotMatch(page, /\.trap\{[^}]*display:none/)
})

test('a blank or malformed submission comes back saying which', async () => {
  for (const [fields, code] of [
    [{ name: '', email: 'x@example.org' }, 'name_and_email_required'],
    [{ name: 'X', email: '' }, 'name_and_email_required'],
    [{ name: 'X', email: 'not-an-address' }, 'bad_email'],
  ]) {
    const r = await submit(fields, { 'x-forwarded-for': '4.4.4.4' })
    assert.match(r.headers.get('location'), new RegExp(`e=${code}`), JSON.stringify(fields))
  }
  const page = await (await GET(`/events/${SLUG}?r=error&e=bad_email&name=X&email=nope`)).text()
  assert.match(page, /does not look right/)
  // What they typed is given back, so nobody retypes their name to fix a typo
  // in their address.
  assert.match(page, /value="X"/)
})

test('too many attempts from one place are slowed, and told so', async () => {
  const ip = { 'x-forwarded-for': '5.5.5.5' }
  const seen = []
  for (let i = 0; i < 7; i++) {
    const r = await submit({ name: `P${i}`, email: `p${i}@example.org` }, ip)
    seen.push(r.headers.get('location'))
  }
  assert.ok(seen.some((l) => /e=too_many/.test(l)), 'the run was limited')
  assert.ok(!/e=too_many/.test(seen[0]), 'the first attempt was not')
})

test('THE LIMIT IS REACHED BEFORE THE DNS LOOKUP, NOT AFTER', async () => {
  // The lookup is the one expensive thing in this handler, and it used to run
  // for every submission including the ones already over the limit — so the
  // limiter guarded everything except the work worth guarding. Counting
  // resolver calls is the only way to see the difference: the redirect looked
  // identical either way.
  let lookups = 0
  _setResolverForTests({
    resolveMx: async () => { lookups += 1; return [{ exchange: 'mx.test', priority: 10 }] },
  })
  try {
    const ip = { 'x-forwarded-for': '6.6.6.6' }
    let limited = 0
    for (let i = 0; i < 9; i++) {
      const r = await submit({ name: `Q${i}`, email: `q${i}@example.org` }, ip)
      if (/e=too_many/.test(r.headers.get('location'))) limited += 1
    }
    assert.ok(limited > 0, 'the run should have been limited')
    // Every submission that was refused must have cost nothing to refuse.
    assert.equal(lookups, 9 - limited,
      `a rejected submission still resolved DNS (${lookups} lookups for ${9 - limited} accepted)`)
  } finally {
    _setResolverForTests({ resolveMx: async () => [{ exchange: 'mx.test', priority: 10 }] })
  }
})

test('a query string cannot write markup into the page', async () => {
  // Everything after the redirect came from a stranger's URL. The outcome is a
  // lookup key into a fixed set; the echoed values go through esc().
  const XSS = encodeURIComponent('"><script>alert(1)</script>')
  const page = await (await GET(`/events/${SLUG}?r=error&e=${XSS}&name=${XSS}&email=${XSS}`)).text()
  assert.doesNotMatch(page, /<script>alert\(1\)<\/script>/)
  assert.match(page, /&lt;script&gt;/)
  // An unrecognised error code shows the generic message rather than itself.
  assert.match(page, /Something broke at our end/)
})

test('registering for an event that does not exist is refused', async () => {
  const r = await handle(new Request(`${ORIGIN}/events/no-such-event`, {
    method: 'POST',
    body: new URLSearchParams({ name: 'X', email: 'x@example.org' }),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  }))
  // Not claimed by the registration handler, so it falls through and 404s
  // rather than recording somebody under an event nobody is running.
  assert.equal(r.status, 404)
  const [{ n }] = await rows("select count(*)::int as n from registrations where event_slug='no-such-event'")
  assert.equal(n, 0)
})

test('a past event shows no form, because there is nothing to register for', async () => {
  const page = await (await GET('/events/what-testing-is-for')).text()
  assert.doesNotMatch(page, /<form class="register"/)
})

const api = (body) => handle(new Request(`${ORIGIN}/api/register`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}))

test('register refuses a typo once and accepts it when confirmed', async () => {
  const body = { name: 'Typo Person', email: 'typo@gmail.con', event: SLUG }
  const first = await api(body)
  assert.equal(first.status, 422)
  assert.deepEqual(await first.json(), { ok: false, error: 'email_typo', suggestion: 'typo@gmail.com' })
  const [{ n: before }] = await rows("select count(*)::int as n from registrations where email='typo@gmail.con'")
  assert.equal(before, 0, 'nothing recorded on the refusal')

  const second = await api({ ...body, confirmEmail: true })
  assert.equal(second.status, 200)
  const [{ n }] = await rows("select count(*)::int as n from registrations where email='typo@gmail.con'")
  assert.equal(n, 1)

  const fixed = await api({ ...body, email: 'typo@gmail.com' })
  assert.equal(fixed.status, 200)
})

test('a registration from the form has source site and status confirmed', async () => {
  const r = await api({ name: 'Site Person', email: 'site@example.org', event: SLUG })
  assert.equal(r.status, 200)
  const [row] = await rows("select source, status from registrations where email='site@example.org'")
  assert.deepEqual({ ...row }, { source: 'site', status: 'confirmed' })
})

test('the server-rendered form refuses x@college.edu.con once and accepts it when confirmed', async () => {
  const typed = 'x@college.edu.con'
  const first = await submit({ name: 'Edu Person', email: typed }, { 'x-forwarded-for': '7.7.7.7' })
  assert.equal(first.status, 303)
  const loc = first.headers.get('location')
  assert.match(loc, /e=email_typo/)
  assert.match(decodeURIComponent(loc), /suggest=x@college\.edu\.com/)
  const [{ n: none }] = await rows("select count(*)::int as n from registrations where email=$$x@college.edu.con$$")
  assert.equal(none, 0)

  const second = await submit({ name: 'Edu Person', email: typed, confirmed: typed }, { 'x-forwarded-for': '7.7.7.7' })
  assert.match(second.headers.get('location'), /r=ok/)
  const [{ n }] = await rows("select count(*)::int as n from registrations where email=$$x@college.edu.con$$")
  assert.equal(n, 1)
})

test('/api/register honours site.emailDomains, like the server-rendered form', async () => {
  const saved = process.env.COMMUNITY_CONFIG_JSON
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({
    site: { name: 'Example Community', url: 'https://example.org', emailDomains: ['naver.com'] },
    events: [{ slug: 'domains-evening', title: 'Domains', start: '2027-06-01' }],
  })
  try {
    const r = await api({ name: 'Gm Person', email: 'name@gmial.com', event: 'domains-evening' })
    assert.equal(r.status, 200, 'gmail is not in this community list, so no correction')
    const typo = await api({ name: 'Nv Person', email: 'name@navor.com', event: 'domains-evening' })
    assert.equal(typo.status, 422)
    assert.equal((await typo.json()).suggestion, 'name@naver.com')
  } finally {
    if (saved === undefined) delete process.env.COMMUNITY_CONFIG_JSON
    else process.env.COMMUNITY_CONFIG_JSON = saved
  }
})

// m10. The app's /register chose among events with TEAMS while the server's
// /api/register picks among events taking REGISTRATION, so the form could
// offer an event the server refuses and omit one it accepts.
test('m10: /register chooses its event by the same feature /api/register picks by', async () => {
  const { readFileSync } = await import('node:fs')
  const page = readFileSync(new URL('../src/pages/Register.jsx', import.meta.url), 'utf8')
  const route = readFileSync(new URL('../lib/http/routes/roster.js', import.meta.url), 'utf8')
  const client = page.match(/forEvent\(Register, '([^']+)'/)?.[1]
  const server = route.match(/pickEvent\(.*?, asked, '([^']+)'\)/)?.[1]
  assert.equal(server, 'registration')
  assert.equal(client, server)
})
