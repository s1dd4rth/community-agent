// Feedback keyed on the pass: every event type can ask, not only a hackathon.
//
// What is under test is mostly what the link refuses to do. The pass link is
// the credential, so a guessed id, an unsigned link, and a registration of an
// event that is not asking all answer the SAME 404 as a page that was never
// there, and the event a response is filed under comes from the registration,
// never from the URL.
import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema, ensureForConfig, ensureFeedbackSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { resolveModules } from '../lib/features.js'
import { main } from '../lib/cli/index.js'

const CONFIG = JSON.stringify({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console', replyTo: 'hello@example.org' },
  events: [
    { slug: 'evening', type: 'meetup', title: 'An Evening', start: '2027-04-01' },
    { slug: 'quiet', type: 'meetup', title: 'A Quiet One', start: '2027-05-01', modules: { feedback: false } },
    {
      slug: 'asked', type: 'meetup', title: 'Asked Twice', start: '2027-06-01',
      feedback: { questions: { ratings: [['talks', 'The talks']], open: [['next', 'What next?']] } },
    },
    { slug: 'nocheck', type: 'meetup', title: 'No Door', start: '2027-07-01', modules: { checkin: false, registration: true } },
    { slug: 'hack-27', type: 'hackathon', title: 'Hack 27', start: '2027-03-06', modules: { judging: false } },
  ],
})
process.env.COMMUNITY_CONFIG_JSON = CONFIG
process.env.BADGE_SECRET = 'feedback-meetup-secret-long-enough'
const { handle } = await import('../lib/http/app.js')
const { feedbackUrl, submit, summary, questions } = await import('../lib/feedback.js')
const { signScoped } = await import('../lib/badges.js')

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
  await ensureFeedbackSchema()
  await ensureForConfig(JSON.parse(CONFIG))
})
beforeEach(async () => {
  await pg.exec('delete from feedback; delete from checkins; delete from registrations; delete from mail_sends; delete from participants')
})

const reg = async (email, name, slug = 'evening', status = 'confirmed') =>
  String((await pg.query('insert into registrations (email, name, event_slug, status) values ($1, $2, $3, $4) returning id', [email, name, slug, status])).rows[0].id)
const checkIn = (id, slug = 'evening') => pg.query("insert into checkins (registration_id, event_slug, desk) values ($1, $2, 'Front door')", [id, slug])
const ask = (path, init) => handle(new Request(`https://example.org${path}`, init))
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search }
const post = (body) => ask('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('a meetup with feedback on validates without teams', () => {
  const m = resolveModules('meetup', {})
  assert.equal(m.feedback, true)
  assert.equal(m.teams, false)
  for (const type of ['meetup', 'conference', 'hackathon']) assert.equal(resolveModules(type, {}).feedback, true, type)
  // Needs somebody to ask: a registration, an import or a team.
  assert.throws(() => resolveModules('meetup', { registration: false, checkin: false }), /modules.feedback needs registration or import or teams/)
  assert.equal(resolveModules('meetup', { registration: false, checkin: false, import: true }).feedback, true)
})

test('a signed pass link opens the form and submits once', async () => {
  const id = await reg('asha@example.org', 'Asha Rao')
  const url = feedbackUrl('https://example.org/', `reg:${id}`)
  assert.equal(url, `https://example.org/feedback?k=${encodeURIComponent(`reg:${id}`)}&s=${signScoped('feedback', `reg:${id}`)}`)

  const open = await ask(pathOf(url).replace('/feedback', '/api/feedback'))
  assert.equal(open.status, 200)
  const form = await open.json()
  assert.equal(form.name, 'Asha Rao')
  assert.equal(form.answered, null)
  // A meetup is not asked about mentors or judging.
  assert.deepEqual(form.questions.ratings.map(([k]) => k), ['checkin', 'wifi', 'food', 'venue'])

  const k = `reg:${id}`
  const s = signScoped('feedback', k)
  assert.equal((await post({ k, sig: s, ratings: { wifi: 2 }, answers: { friction: 'first' } })).status, 200)
  assert.equal((await post({ k, sig: s, ratings: { wifi: 5 }, answers: { friction: 'second' } })).status, 200)
  const rows = (await pg.query('select event_slug, subject_key, ratings, answers from feedback')).rows
  assert.equal(rows.length, 1, 'a second submit replaces the first')
  assert.equal(rows[0].event_slug, 'evening')
  assert.equal(rows[0].subject_key, k)
  assert.deepEqual(rows[0].ratings, { wifi: 5 })
  assert.deepEqual(rows[0].answers, { friction: 'second' })
  assert.ok((await (await ask(pathOf(url).replace('/feedback', '/api/feedback'))).json()).answered)
})

test('an unsigned or wrong-event link is 404', async () => {
  const good = await reg('a@example.org', 'A')
  const quiet = await reg('q@example.org', 'Q', 'quiet')
  const pending = await reg('p@example.org', 'P', 'evening', 'pending')
  const sig = (id) => signScoped('feedback', `reg:${id}`)
  const get = (k, s) => ask(`/api/feedback?k=${encodeURIComponent(k)}&s=${s}`)
  const same = async (res) => { assert.equal(res.status, 404); return JSON.stringify(await res.json()) }

  const missing = await same(await ask('/api/nothing-here'))
  assert.equal(await same(await get(`reg:${good}`, 'deadbeefdeadbeef')), missing, 'wrong signature')
  assert.equal(await same(await get(`reg:${good}`, '')), missing, 'no signature')
  assert.equal(await same(await get(`reg:${good}`, signScoped('badge', `reg:${good}`))), missing, 'a signature made for another scope')
  assert.equal(await same(await get('reg:99999', sig(99999))), missing, 'a registration that does not exist')
  assert.equal(await same(await get(`reg:${quiet}`, sig(quiet))), missing, 'an event with feedback off')
  assert.equal(await same(await get(`reg:${pending}`, sig(pending))), missing, 'a registration that is not confirmed')
  // Neither does a POST file anything for them.
  for (const [k, s] of [[`reg:${good}`, 'deadbeefdeadbeef'], [`reg:${quiet}`, sig(quiet)], ['reg:99999', sig(99999)], [`reg:${pending}`, sig(pending)]]) {
    assert.equal((await post({ k, sig: s, ratings: { wifi: 3 } })).status, 404)
  }
  assert.equal((await pg.query('select 1 from feedback')).rows.length, 0)
  // The event comes from the registration: naming another in the URL changes nothing.
  assert.equal((await ask(`/api/feedback?k=${encodeURIComponent(`reg:${good}`)}&s=${sig(good)}&event=quiet`)).status, 200)
  await post({ k: `reg:${good}`, sig: sig(good), event: 'hack-27', ratings: { wifi: 4 } })
  assert.equal((await pg.query('select event_slug from feedback')).rows[0].event_slug, 'evening')
})

test('the summary of a meetup reads responses of invited and of checked in', async () => {
  const ids = []
  for (const n of ['a', 'b', 'c', 'd']) ids.push(await reg(`${n}@example.org`, n.toUpperCase()))
  const pendingId = await reg('p@example.org', 'P', 'evening', 'pending')
  await reg('o@example.org', 'Other', 'asked')
  await checkIn(ids[0]); await checkIn(ids[1]); await checkIn(ids[2])
  await checkIn(pendingId) // not confirmed: not counted anywhere
  for (const n of ['a', 'b']) await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('feedback:evening', $1, 'p')", [`${n}@example.org`])
  await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('feedback:evening', 'noid@example.org', null)")
  await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('feedback:asked', 'o@example.org', 'p')")
  await submit(`reg:${ids[0]}`, { ratings: { wifi: 4 }, eventSlug: 'evening' })
  await submit(`reg:${ids[1]}`, { ratings: { wifi: 2 }, eventSlug: 'evening' })

  const s = await summary({ eventSlug: 'evening' })
  assert.equal(s.responses, 2)
  assert.equal(s.invited, 2, 'only sends with a provider id, and only this event')
  assert.equal(s.checkedIn, 3, 'confirmed registrations that were checked in')
  assert.ok(Array.isArray(s.questions.ratings))
  assert.equal(s.ratings.find((r) => r.id === 'wifi').mean, 3)

  // Check-in off: no door, so no denominator, said as null and not as zero.
  assert.equal((await summary({ eventSlug: 'nocheck' })).checkedIn, null)
  // Another event's answers are not in this one.
  assert.equal((await summary({ eventSlug: 'asked' })).responses, 0)

  // Over HTTP too, behind the admin token.
  process.env.ADMIN_TOKEN = 'feedback-meetup-admin-token-long'
  const r = await ask('/api/feedback/summary?event=evening', { headers: { authorization: `Bearer ${process.env.ADMIN_TOKEN}` } })
  const d = await r.json()
  assert.deepEqual([d.responses, d.invited, d.checkedIn], [2, 2, 3])
})

test('a buyer with two passes: one invited address, two responses, and every figure is of its own population', async () => {
  const a = await reg('buyer@example.org', 'Asha Rao')
  const b = await reg('buyer@example.org', 'Bala Iyer')
  const c = await reg('chitra@example.org', 'Chitra Nair')
  for (const id of [a, b, c]) await checkIn(id)
  await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('feedback:evening', 'buyer@example.org', 'p'), ('feedback:evening', 'chitra@example.org', 'p')")
  await submit(`reg:${a}`, { ratings: { wifi: 4 }, eventSlug: 'evening' })
  await submit(`reg:${b}`, { ratings: { wifi: 5 }, eventSlug: 'evening' })

  const s = await summary({ eventSlug: 'evening' })
  assert.equal(s.responses, 2)
  assert.equal(s.invited, 2, 'addresses')
  assert.equal(s.checkedIn, 3, 'passes')
  assert.equal(s.respondingInvited, 1, 'two passes, one address: 1 of 1 invited, never 2 of 1')
  assert.equal(s.doorResponses, 2, 'passes that answered, of passes checked in')
  assert.ok(s.respondingInvited <= s.invited && s.doorResponses <= s.checkedIn)
  assert.equal(s.responseRate, 50, 'responding addresses of invited addresses')
  assert.equal(s.codeResponses, 0)
})

test('a hackathon participant-code response still counts, as its own figure', async () => {
  await pg.query("insert into participants (event_slug, code, email, name) values ('hack-27', 'ABC123', 'p@example.org', 'Pat')")
  await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('feedback:hack-27', 'p@example.org', 'p')")
  await submit('ABC123', { ratings: { wifi: 3 }, eventSlug: 'hack-27' })
  const s = await summary({ eventSlug: 'hack-27' })
  assert.equal(s.responses, 1)
  assert.equal(s.codeResponses, 1)
  assert.equal(s.invited, 1)
  assert.equal(s.respondingInvited, 1, 'the code resolves to the invited address')
  assert.equal(s.doorResponses, 0, 'nobody checked in: 0 of the door, not a share of the invited')
})

test('questions come from the event config, and hackathon-only ones need teams', async () => {
  assert.deepEqual((await questions('asked')).ratings, [['talks', 'The talks']])
  assert.deepEqual((await questions('asked')).open, [['next', 'What next?']])
  const hack = (await questions('hack-27')).ratings.map(([k]) => k)
  // Mentors follow teams; judging follows the judging module (off for hack-27).
  assert.ok(hack.includes('mentors'))
  assert.ok(!hack.includes('judging'), 'a hackathon with judging off is not asked about judging')
  const meet = (await questions('evening')).ratings.map(([k]) => k)
  assert.ok(!meet.includes('mentors') && !meet.includes('judging'))
  // A response to a question this event does not ask is dropped.
  const id = await reg('z@example.org', 'Z', 'evening')
  await submit(`reg:${id}`, { ratings: { mentors: 5, wifi: 3 }, eventSlug: 'evening' })
  assert.deepEqual((await pg.query('select ratings from feedback')).rows[0].ratings, { wifi: 3 })
})

test('hackathon participant-code links still work', async () => {
  const { sign } = await import('../lib/badges.js')
  await pg.query("insert into participants (code, name, email, event_slug) values ('HK-0001', 'Hari Kumar', 'hari@example.org', 'hack-27')")
  const c = 'HK-0001'
  const res = await ask(`/api/feedback?c=${c}&s=${sign(c)}`)
  assert.equal(res.status, 200)
  assert.equal((await res.json()).name, 'Hari Kumar')
  // Every way of not opening is the one 404 body of a page that was never there.
  const want = JSON.stringify(await (await ask('/api/nothing-here')).json())
  const bad = await ask(`/api/feedback?c=${c}&s=0000000000000000`)
  assert.equal(bad.status, 404)
  assert.equal(JSON.stringify(await bad.json()), want, 'a bad signature')
  const unsigned = await ask(`/api/feedback?c=${c}`)
  assert.equal(unsigned.status, 404)
  assert.equal(JSON.stringify(await unsigned.json()), want, 'no signature')
  const nobody = await ask(`/api/feedback?c=NOBODY-1&s=${sign('NOBODY-1')}`)
  assert.equal(nobody.status, 404)
  assert.equal(JSON.stringify(await nobody.json()), want, 'a signed code that names nobody')
  const posted = await post({ code: c, sig: '0000000000000000', ratings: { mentors: 5 } })
  assert.equal(posted.status, 404)
  assert.equal(JSON.stringify(await posted.json()), want, 'a bad signature on submit')
  const postedNobody = await post({ code: 'NOBODY-1', sig: sign('NOBODY-1'), ratings: { mentors: 5 } })
  assert.equal(JSON.stringify(await postedNobody.json()), want)
  assert.equal((await post({ code: c, sig: sign(c), ratings: { mentors: 5 } })).status, 200)
  const row = (await pg.query('select event_slug, subject_key, ratings from feedback')).rows[0]
  assert.deepEqual([row.event_slug, row.subject_key, row.ratings], ['hack-27', c, { mentors: 5 }])
  // A participant code is not a pass: the pass form of the same string is no credential.
  assert.equal((await ask(`/api/feedback?k=${c}&s=${sign(c)}`)).status, 404)
})

// ── send --template feedback ────────────────────────────────────────────────

const realFetch = globalThis.fetch
let dir, printed, realLog
const io = () => { const lines = []; const errors = []; return { cwd: dir, lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'community-feedback-'))
  mkdirSync(join(dir, 'templates'))
  writeFileSync(join(dir, 'templates', 'feedback.txt'), 'subject: How was {{event_title}}?\n\nHi {{first_name}},\n\nTell us: {{feedback_url}}\n\nLeave: {{unsubscribe_url}}\n')
  printed = []
  realLog = console.log
  console.log = (...a) => printed.push(a.join(' '))
})
afterEach(() => {
  console.log = realLog
  globalThis.fetch = realFetch
  process.env.COMMUNITY_CONFIG_JSON = CONFIG
  delete process.env.RESEND_API_KEY
  rmSync(dir, { recursive: true, force: true })
})

test('send --template feedback --to checked-in renders feedback_url per person', async () => {
  const a = await reg('asha@example.org', 'ASHA RAO')
  const b = await reg('bala@example.org', 'Bala')
  const b2 = await reg('bala@example.org', 'Bala') // a second pass for the same address
  await reg('chitra@example.org', 'Chitra') // never checked in
  await checkIn(a); await checkIn(b)
  const t = io()
  const args = ['send', '--event', 'evening', '--template', 'feedback', '--to', 'checked-in']
  assert.equal(await main(args, t), 0, t.errors.join('\n'))
  assert.match(t.lines.join('\n'), /^2 will get "How was An Evening\?" /m)
  const preview = readFileSync(join(dir, '.data', 'previews', 'evening-feedback.txt'), 'utf8')
  assert.match(preview, /^Hi Asha,$/m)
  assert.match(preview, new RegExp(`Tell us: https://example\\.org/feedback\\?k=reg%3A${a}&s=${signScoped('feedback', `reg:${a}`)}$`, 'm'))

  // A test copy carries a marked sample, not anyone's signed link.
  const copy = io()
  assert.equal(await main([...args, '--test', 'me@example.org'], copy), 0, copy.errors.join('\n'))
  assert.match(printed.join('\n'), /Tell us: https:\/\/example\.org\/feedback\?k=sample&s=sample-not-a-real-link/)

  // For real, through a stubbed provider: Bala's two passes are one message
  // with both links, each signed for its own registration.
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({ ...JSON.parse(CONFIG), mail: { from: 'Example <hello@send.example.org>', provider: 'resend', replyTo: 'hello@send.example.org' } })
  process.env.RESEND_API_KEY = 're_test'
  const bodies = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    bodies.push(body)
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ data: [].concat(body).map((_, i) => ({ id: `em_${i}` })) }), text: async () => '' }
  }
  const sent = io()
  assert.equal(await main([...args, '--send', '--confirm', '2'], sent), 0, sent.errors.join('\n'))
  const mails = bodies.flat()
  assert.equal(mails.length, 2)
  const balas = mails.find((m) => m.to.includes('bala@example.org')).text
  for (const id of [b, b2]) assert.ok(balas.includes(`s=${signScoped('feedback', `reg:${id}`)}`), `link for ${id}`)
  // The ledger kind is feedback:<event>, which is what the summary counts.
  const ledger = (await pg.query('select kind, recipient_key from mail_sends order by recipient_key')).rows
  assert.deepEqual(ledger, [
    { kind: 'feedback:evening', recipient_key: 'asha@example.org' },
    { kind: 'feedback:evening', recipient_key: 'bala@example.org' },
  ])
  assert.equal((await summary({ eventSlug: 'evening' })).invited, 2)
})

test('send refuses {{feedback_url}} where it cannot be filled', async () => {
  writeFileSync(join(dir, 'templates', 'bad.txt'), 'subject: x\n\n{{feedback_url}}\n')
  const t = io()
  assert.equal(await main(['send', '--event', 'quiet', '--template', 'bad', '--to', 'registered'], t), 1)
  assert.match(t.errors.join('\n'), /feedback_url.*feedback is off/s)
  const sp = io()
  assert.equal(await main(['send', '--event', 'evening', '--template', 'bad', '--to', 'speakers'], sp), 1)
})

test('a feedback reminder is its own send: it reaches people the invitation already did', async () => {
  writeFileSync(join(dir, 'templates', 'feedback-reminder.txt'), 'subject: Still time\n\nTell us: {{feedback_url}}\n')
  const a = await reg('asha@example.org', 'Asha')
  await checkIn(a)
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({ ...JSON.parse(CONFIG), mail: { from: 'Example <hello@send.example.org>', provider: 'resend', replyTo: 'hello@send.example.org' } })
  process.env.RESEND_API_KEY = 're_test'
  const bodies = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    bodies.push(body)
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ data: [].concat(body).map((_, i) => ({ id: `em_${i}` })) }), text: async () => '' }
  }
  const go = (template, confirm) => main(['send', '--event', 'evening', '--template', template, '--to', 'checked-in', '--send', '--confirm', String(confirm)], io())
  assert.equal(await go('feedback', 1), 0)
  assert.equal(bodies.flat().length, 1)
  // 1. The reminder goes to the same person: it is not skipped.
  assert.equal(await go('feedback-reminder', 1), 0)
  assert.equal(bodies.flat().length, 2, 'asha got the reminder')
  assert.deepEqual((await pg.query('select kind from mail_sends order by kind')).rows.map((r) => r.kind), ['feedback:evening', 'feedback:evening:feedback-reminder'])
  // 2. Invited counts people, not sends.
  assert.equal((await summary({ eventSlug: 'evening' })).invited, 1)
  // 3. A second send of the same reminder skips her.
  const again = io()
  assert.equal(await main(['send', '--event', 'evening', '--template', 'feedback-reminder', '--to', 'checked-in'], again), 0)
  assert.match(again.lines.join('\n'), /^0 will get .*\(1 already sent/m)
})

test('an event whose slug has an underscore does not pick up another event\'s sends', async () => {
  for (const [kind, who] of [['feedback:a_b', 'one@example.org'], ['feedback:a_b:feedback-reminder', 'two@example.org'], ['feedback:axb', 'x@example.org'], ['feedback:axb:feedback-reminder', 'y@example.org'], ['feedback:a_bc', 'z@example.org']]) {
    await pg.query('insert into mail_sends (kind, recipient_key, provider_id) values ($1, $2, $3)', [kind, who, 'p'])
  }
  assert.equal((await summary({ eventSlug: 'a_b' })).invited, 2)
  assert.equal((await summary({ eventSlug: 'axb' })).invited, 2)
})
