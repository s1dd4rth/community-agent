// Not writing to people who asked not to be written to.
//
// The whole file is one idea checked from several directions: an opt-out is a
// decision a person made, and the only acceptable failure is refusing to send
// something we could have sent. Sending to somebody who opted out is
// unrecallable and arrives with their name on it.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { optOut, optedOut, partition, countOptOuts } from '../lib/optouts.js'
import { send, sendBatch } from '../lib/mail/index.js'
import { splitName, pushable, listContacts, listAudiences } from '../lib/mail/contacts.js'

process.env.HACKATHON_CONFIG = 'hackathon.config.example.js'
process.env.MAIL_PROVIDER = 'console'
// Every non-transactional send now requires a signable unsubscribe link, so a
// test that sends one needs a key. That the suite went red without this is the
// guard doing its job.
process.env.BADGE_SECRET = 'a-test-signing-key-long-enough-to-pass'

let pg
const real = async (strings, ...vals) => {
  const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
  if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
  return (await pg.query(text, vals)).rows
}

before(async () => {
  pg = new PGlite()
  _setDbForTests(real)
  await ensureSchema()
  await ensureMailModel()
})

beforeEach(async () => {
  _setDbForTests(real)
  await pg.query('delete from mail_optouts')
  await pg.query('delete from mail_sends')
})

const msg = (to) => ({ to, subject: 'Hello', text: 'A message.' })

// ── the record itself ────────────────────────────────────────────────────────

test('an opt-out is stored lowercased and asking twice is not an error', async () => {
  await optOut('Asha@Example.org', { source: 'resend' })
  await optOut('asha@example.org', { source: 'manual' })
  assert.equal(await countOptOuts(), 1)
  assert.ok((await optedOut()).has('asha@example.org'))
})

test('partition returns BOTH halves, because the skipped count is not noise', async () => {
  // A run that mails forty of fifty-two and reports "40 sent" is true and
  // useless. Whoever approves a send needs to know who is being left out.
  await optOut('gone@example.org')
  const { allowed, suppressed } = await partition(['here@example.org', 'GONE@example.org', 'also@example.org'])
  assert.deepEqual(allowed, ['here@example.org', 'also@example.org'])
  assert.deepEqual(suppressed, ['gone@example.org'])
})

// ── the send path ────────────────────────────────────────────────────────────

test('send() refuses somebody who has opted out', async () => {
  await optOut('gone@example.org')
  const r = await send(msg('gone@example.org'))
  assert.equal(r.skipped, true)
  assert.equal(r.reason, 'opted out')
  assert.deepEqual(r.optedOut, ['gone@example.org'])
  assert.ok(!r.id, 'nothing was sent, so there is no id')
})

test('one opted-out recipient stops the whole message', async () => {
  // A message addressed to three people where one has opted out is not two
  // thirds acceptable. There is no way to send it to "most of" the To line.
  await optOut('gone@example.org')
  const r = await send(msg(['here@example.org', 'gone@example.org']))
  assert.equal(r.skipped, true)
  assert.equal(r.reason, 'opted out')
})

test('A TRANSACTIONAL REPLY STILL GOES, because they just asked for it', async () => {
  // Somebody who left the announcements list and then registers for a talk has
  // made a new and specific request. Refusing it would mean they sign up and
  // hear nothing.
  await optOut('gone@example.org')
  const r = await send(msg('gone@example.org'), { transactional: true })
  assert.ok(r.id, 'the confirmation was sent')
  assert.ok(!r.skipped)
})

test('forgetting the flag fails in the safe direction', async () => {
  // The default is to respect the opt-out, so the mistake anybody actually
  // makes — not passing transactional — refuses to send rather than sending.
  await optOut('gone@example.org')
  const r = await send(msg('gone@example.org'), {})
  assert.equal(r.skipped, true)
})

// ── the batch path ───────────────────────────────────────────────────────────

test('a batch drops opted-out recipients and SAYS how many', async () => {
  await optOut('gone@example.org')
  const r = await sendBatch([msg('here@example.org'), msg('gone@example.org'), msg('also@example.org')])
  assert.equal(r.sent, 2)
  assert.equal(r.optedOut, 1, 'the count is reported, never swallowed')
  assert.deepEqual(r.failed, [])
})

test('a dry run reports the suppressed count before anybody approves it', async () => {
  await optOut('gone@example.org')
  const r = await sendBatch([msg('here@example.org'), msg('gone@example.org')], { dryRun: true })
  assert.equal(r.dryRun, true)
  assert.equal(r.would, 1)
  assert.equal(r.optedOut, 1)
})

test('a batch has NO transactional escape hatch', async () => {
  // By definition a batch is not a reply to something one person just did, so
  // there is no exception to make. Passing the flag must change nothing.
  await optOut('gone@example.org')
  const r = await sendBatch([msg('gone@example.org')], { transactional: true })
  assert.equal(r.sent, 0)
  assert.equal(r.optedOut, 1)
})

// ── the Resend side ──────────────────────────────────────────────────────────

// ── pushing people INTO an audience ──────────────────────────────────────────
//
// The direction that can undo every other test in this file. Somebody who
// unsubscribed here is NOT in the provider's audience — that is what leaving
// means — so the naive test, "add everybody the audience does not have", picks
// out exactly the people who left and puts them back, as subscribed contacts.

test('SOMEBODY WHO OPTED OUT IS NEVER PUSHED BACK INTO THE AUDIENCE', () => {
  // The shape that matters: `gone` is absent from `known` for the one reason
  // that must not be read as permission — they left.
  const people = [
    { email: 'here@example.org', name: 'Here' },
    { email: 'gone@example.org', name: 'Gone' },
  ]
  const { add, suppressed } = pushable(people, {
    known: new Set(),
    blocked: new Set(['gone@example.org']),
  })
  assert.deepEqual(add.map((p) => p.email), ['here@example.org'])
  assert.deepEqual(suppressed.map((p) => p.email), ['gone@example.org'])
})

test('the two reasons for not pushing somebody are counted separately', () => {
  // "Already there" and "asked to be left alone" are not the same fact, and a
  // single skipped count that merges them hides the one worth reading.
  const people = [
    { email: 'new@example.org' },
    { email: 'already@example.org' },
    { email: 'gone@example.org' },
  ]
  const { add, suppressed } = pushable(people, {
    known: new Set(['already@example.org']),
    blocked: new Set(['gone@example.org']),
  })
  assert.deepEqual(add.map((p) => p.email), ['new@example.org'])
  assert.deepEqual(suppressed.map((p) => p.email), ['gone@example.org'])
})

test('an address is matched however it was capitalised or spaced', () => {
  // optedOut() stores lowercase; a registration row may not be. Comparing them
  // raw would let somebody who opted out as GONE@ be pushed back as gone@.
  const { add, suppressed } = pushable([{ email: '  GONE@Example.org ' }], {
    known: new Set(),
    blocked: new Set(['gone@example.org']),
  })
  assert.deepEqual(add, [])
  assert.equal(suppressed.length, 1)
})

test('an empty address is skipped rather than pushed as an empty contact', () => {
  const { add, suppressed } = pushable([{ email: '' }, { email: null }], {
    known: new Set(), blocked: new Set(),
  })
  assert.deepEqual(add, [])
  assert.deepEqual(suppressed, [])
})

test('the opt-out set comes from the table, so the two agree', async () => {
  // Ties the pure function to the real source. optedOut() throws rather than
  // returning an empty set when the table cannot be read, which is what stops
  // a wobbly database from being read as "nobody has opted out".
  await optOut('left@example.org')
  const blocked = await optedOut()
  const { add, suppressed } = pushable(
    [{ email: 'left@example.org' }, { email: 'stayed@example.org' }],
    { known: new Set(), blocked },
  )
  assert.deepEqual(add.map((p) => p.email), ['stayed@example.org'])
  assert.deepEqual(suppressed.map((p) => p.email), ['left@example.org'])
})

// ── reading a list that does not fit in one response ─────────────────────────
//
// Resend pages these with limit/after and says `has_more`. Taking only the
// first page fails in both directions at once and raises nothing: the request
// succeeded, the answer was just partial.

const page = (body) => ({
  status: 200, ok: true,
  json: async () => body,
  text: async () => JSON.stringify(body),
})

test('EVERY page of contacts is read, not just the first', async () => {
  // The one that matters: `gone@` is on page two. Stopping at page one means
  // their unsubscribe is never brought back and this platform keeps writing.
  const seen = []
  const fetchImpl = async (url) => {
    seen.push(url)
    if (!url.includes('after=')) {
      return page({ has_more: true, data: [{ id: 'c1', email: 'here@example.org', unsubscribed: false }] })
    }
    return page({ has_more: false, data: [{ id: 'c2', email: 'GONE@example.org', unsubscribed: true }] })
  }
  const contacts = await listContacts('aud_1', { apiKey: 'k', fetchImpl })
  assert.equal(contacts.length, 2, 'both pages should be read')
  assert.deepEqual(contacts.map((c) => c.email), ['here@example.org', 'gone@example.org'])
  assert.equal(contacts[1].unsubscribed, true)
  assert.equal(seen.length, 2)
  assert.match(seen[1], /after=c1/, 'the second request pages from the last id of the first')
})

test('audiences page the same way', async () => {
  const fetchImpl = async (url) => (url.includes('after=')
    ? page({ has_more: false, data: [{ id: 'a2', name: 'Two' }] })
    : page({ has_more: true, data: [{ id: 'a1', name: 'One' }] }))
  const out = await listAudiences({ apiKey: 'k', fetchImpl })
  assert.deepEqual(out.map((a) => a.name), ['One', 'Two'])
})

test('a has_more that never turns false throws rather than returning a partial list', async () => {
  // Refusing to hand back a list the caller would read as complete. Giving up
  // is a fine thing to do and a terrible thing to do silently.
  let n = 0
  const fetchImpl = async () => { n += 1; return page({ has_more: true, data: [{ id: `c${n}` }] }) }
  await assert.rejects(
    () => listContacts('aud_1', { apiKey: 'k', fetchImpl }),
    /refusing to treat a partial list as complete/,
  )
})

test('a page with no id to continue from stops instead of looping for ever', async () => {
  const fetchImpl = async () => page({ has_more: true, data: [{ email: 'x@example.org' }] })
  const out = await listContacts('aud_1', { apiKey: 'k', fetchImpl })
  assert.equal(out.length, 1)
})

// ── recorded now, or already on file ─────────────────────────────────────────

test('optOut says whether it actually recorded anything', async () => {
  // Both are successes. Counting them the same is how a run that changed
  // nothing reports "recorded 37 unsubscribes" — true of nothing that happened.
  const first = await optOut('twice@example.org')
  assert.equal(first.created, true)
  const second = await optOut('twice@example.org')
  assert.equal(second.created, false, 'the second is already on file, not a new decision')
  assert.equal(second.email, 'twice@example.org')
})

test('a name is split without inventing a surname', async () => {
  assert.deepEqual(splitName('Asha Kumar'), { firstName: 'Asha', lastName: 'Kumar' })
  assert.deepEqual(splitName('Asha'), { firstName: 'Asha', lastName: null })
  assert.deepEqual(splitName('Asha Kumar Iyer'), { firstName: 'Asha', lastName: 'Kumar Iyer' })
  assert.deepEqual(splitName(''), { firstName: null, lastName: null })
  assert.deepEqual(splitName(null), { firstName: null, lastName: null })
})


// ── nothing we decided to send goes out unleavable ───────────────────────────

test('WITHOUT A SIGNING KEY, A BULK SEND IS REFUSED RATHER THAN SENT', async () => {
  // A list you cannot leave is not a list, and the only one-click option the
  // recipient has left is the spam button — which costs the sending domain
  // rather than one subscriber.
  const key = process.env.BADGE_SECRET
  process.env.BADGE_SECRET = ''
  try {
    await assert.rejects(() => sendBatch([msg('someone@example.org')]), /no unsubscribe link can be made/)
    await assert.rejects(() => send(msg('someone@example.org')), /BADGE_SECRET is not set/)
  } finally { process.env.BADGE_SECRET = key }
})

test('but a transactional reply still goes, key or no key', async () => {
  // A confirmation for something the person did five seconds ago is not a list
  // they are on, so there is nothing for them to leave.
  const key = process.env.BADGE_SECRET
  process.env.BADGE_SECRET = ''
  try {
    const r = await send(msg('someone@example.org'), { transactional: true })
    assert.ok(r.id, 'the confirmation was sent')
  } finally { process.env.BADGE_SECRET = key }
})

test('a single-recipient message actually carries the one-click headers', async () => {
  // Asserted on what the provider was handed, not on the helper that builds
  // them — the helper is tested elsewhere, and the thing that can silently
  // break is the wiring between the two.
  const said = []
  const log = console.log
  console.log = (...a) => said.push(a.join(' '))
  try {
    await send(msg('headers@example.org'))
  } finally { console.log = log }
  const out = said.join('\n')
  assert.match(out, /List-Unsubscribe: <https:\/\/[^>]*\/unsubscribe\?/)
  assert.match(out, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/)
})

test('a message to several people carries no unsubscribe header at all', async () => {
  // The header names one address. With three recipients there is no honest
  // value to put in it, and a header that unsubscribes the wrong person is
  // worse than no header.
  const said = []
  const log = console.log
  console.log = (...a) => said.push(a.join(' '))
  try {
    await send(msg(['one@example.org', 'two@example.org']))
  } finally { console.log = log }
  assert.doesNotMatch(said.join('\n'), /List-Unsubscribe/)
})
