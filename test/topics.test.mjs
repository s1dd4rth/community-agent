// The suggestion box on the front page.
//
// A public form that writes to a database, so the interesting assertions are
// not "does it work" but "what does it refuse", and — because this is the only
// place on the site where a stranger's words reach storage — "does any of it
// ever come back out onto a page".
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { suggestTopic, recentTopics, topicStats, MAX_TOPIC } from '../lib/topics.js'

process.env.COMMUNITY_CONFIG = 'community.config.example.js'
process.env.MAIL_PROVIDER = 'console'
const { handle } = await import('../lib/http/app.js')
const { _resetLimitsForTests } = await import('../lib/http/routes/documents.js')

const ORIGIN = 'http://x'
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

beforeEach(async () => {
  _resetLimitsForTests()
  await pg.query('delete from topic_suggestions')
})

const rows = async (q) => (await pg.query(q)).rows
const send = (fields, ip = '5.5.5.5') => handle(new Request(`${ORIGIN}/`, {
  method: 'POST',
  body: new URLSearchParams(fields),
  headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
}))

// ── the box exists and asks for one thing ────────────────────────────────────

test('the front page carries the form, and only the topic is required', async () => {
  const page = await (await handle(new Request(ORIGIN + '/'))).text()
  assert.match(page, /<section id="suggest">/)
  assert.match(page, /name="topic"[^>]*required|required[^>]*name="topic"/s)
  // Name and email are asked for and marked optional. If either becomes
  // required, the person this box exists for stops filling it in.
  assert.doesNotMatch(page, /<input id="sg-name"[^>]*required/)
  assert.doesNotMatch(page, /<input id="sg-email"[^>]*required/)
})

// ── what it stores ───────────────────────────────────────────────────────────

test('a suggestion is recorded, and answers with a redirect rather than a page', async () => {
  const r = await send({ topic: 'Pricing for early-stage B2B' })
  assert.equal(r.status, 303, 'POST-then-redirect: a refresh must not resubmit')
  assert.match(r.headers.get('location'), /t=ok/)
  assert.match(r.headers.get('location'), /#suggest/, 'and lands back at the box')

  const [row] = await rows('select topic, name, email from topic_suggestions')
  assert.equal(row.topic, 'Pricing for early-stage B2B')
  assert.equal(row.name, null)
  assert.equal(row.email, null)
})

test('a name and address are kept when given, because the follow-up is the point', async () => {
  await send({ topic: 'Discovery with no research budget', name: 'Asha', email: 'Asha@Example.org' })
  const [row] = await rows('select name, email from topic_suggestions')
  assert.equal(row.name, 'Asha')
  assert.equal(row.email, 'asha@example.org', 'stored lowercased, as everywhere else here')
})

test('two people asking for the same thing is the signal, not a duplicate', async () => {
  await send({ topic: 'Pricing' }, '1.1.1.1')
  await send({ topic: 'Pricing' }, '2.2.2.2')
  const [{ n }] = await rows('select count(*)::int as n from topic_suggestions')
  assert.equal(n, 2, 'collapsing these would delete the only measure of demand')
})

// ── what it refuses ──────────────────────────────────────────────────────────

test('an empty suggestion is an error and stores nothing', async () => {
  const r = await send({ topic: '   ', name: 'Asha' })
  assert.match(r.headers.get('location'), /t=error/)
  assert.deepEqual(await rows('select * from topic_suggestions'), [])
})

test('the honeypot is answered with success and stores nothing', async () => {
  // Answered as though it worked. Telling a bot which check it failed is how
  // the next version of it stops failing that check.
  const r = await send({ topic: 'Buy cheap watches', website: 'http://spam.example' })
  assert.match(r.headers.get('location'), /t=ok/)
  assert.deepEqual(await rows('select * from topic_suggestions'), [])
})

test('a flood from one address is stopped, and hands back what was typed', async () => {
  const topic = 'A thought somebody spent a minute writing'
  for (let i = 0; i < 6; i++) await send({ topic: `${topic} ${i}` }, '9.9.9.9')
  const r = await send({ topic }, '9.9.9.9')
  const loc = r.headers.get('location')
  assert.match(loc, /t=too_many/)

  // Asserted on the PAGE, not the Location header. The first version of this
  // matched a regex against decodeURIComponent(loc) and failed, because form
  // encoding writes a space as "+" and decodeURIComponent leaves it alone —
  // the behaviour was right and the assertion was reading the wrong artefact.
  // What actually matters is whether the person gets their sentence back, so
  // that is what is checked: follow the redirect and look at the textarea.
  const page = await (await handle(new Request(ORIGIN + loc.replace('#suggest', '')))).text()
  assert.match(page, /A thought somebody spent a minute writing<\/textarea>/,
    'a rate limit must not also cost them the sentence they just wrote')
})

test('a topic longer than the cap is truncated, not refused', async () => {
  // The person wrote too much, which is not a reason to lose what they meant.
  await send({ topic: 'x'.repeat(MAX_TOPIC + 500) })
  const [row] = await rows('select topic from topic_suggestions')
  assert.equal(row.topic.length, MAX_TOPIC)
})

test('an unusable address is dropped while the suggestion is kept', async () => {
  // An address we know is wrong is worse than none: it looks like a way to
  // reply and is not. The topic is the thing being collected, so it survives.
  await send({ topic: 'Design systems', email: 'not-an-address' })
  const [row] = await rows('select topic, email from topic_suggestions')
  assert.equal(row.topic, 'Design systems')
  assert.equal(row.email, null)
})

// ── and none of it is ever published ─────────────────────────────────────────

test('NOTHING SUBMITTED HERE APPEARS ON ANY PAGE', async () => {
  // The load-bearing one. A suggestion arrived from somebody answering the
  // organisers, not posting to an audience, and rendering it would be a use
  // they never agreed to. It would also turn the box into a way to get words
  // onto the site, which is a different and much worse form.
  const secret = 'ZZQQ-private-suggestion-marker'
  await send({ topic: secret, name: 'Private Person', email: 'private@example.org' })

  for (const p of ['/', '/events', '/other-communities', '/sitemap.xml']) {
    const body = await (await handle(new Request(ORIGIN + p))).text()
    assert.doesNotMatch(body, new RegExp(secret), `${p} rendered a submitted topic`)
    assert.doesNotMatch(body, /Private Person/, `${p} rendered a submitter's name`)
    assert.doesNotMatch(body, /private@example\.org/, `${p} rendered a submitter's address`)
  }
})

test('the page tells the person it worked, without quoting them back', async () => {
  // The marker is deliberately nonsense. The first version of this test used a
  // plausible topic and failed against the form's own placeholder, which
  // suggests example topics in exactly that register — a test that asserts a
  // real-sounding phrase is absent from a page full of real-sounding phrases
  // is testing the wording, not the behaviour.
  await send({ topic: 'QQZX-echo-marker-9182' })
  const page = await (await handle(new Request(`${ORIGIN}/?t=ok`))).text()
  assert.match(page, /That is on the list/)
  // A form that echoes the last few answers is a form that will be used to
  // publish something else.
  assert.doesNotMatch(page, /QQZX-echo-marker-9182/)
})

// ── the organiser's side ─────────────────────────────────────────────────────

test('recentTopics is newest first and topicStats counts both things', async () => {
  await suggestTopic({ topic: 'first' })
  await suggestTopic({ topic: 'second', name: 'B', email: 'b@example.org' })
  const list = await recentTopics()
  assert.equal(list[0].topic, 'second', 'the question is always what people ask for lately')

  const stats = await topicStats()
  assert.equal(stats.total, 2)
  assert.equal(stats.contactable, 1, 'how many can actually be replied to')
})

test('suggestTopic refuses an empty topic rather than writing a blank row', async () => {
  await assert.rejects(() => suggestTopic({ topic: '  ' }), /needs a topic/)
})
