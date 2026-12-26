// `community-agent send`, driven through main() with a scripted io, PGlite and
// the console mail provider. The command reaches real people, so what is under
// test is mostly what it refuses to do: send without --confirm, send on a count
// that has gone stale, send a template with a hole in it.
import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema, ensureForConfig } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { segment, firstName } from '../lib/segments.js'
import { passValid, passUrl } from '../lib/checkin.js'
import { main } from '../lib/cli/index.js'
import { sendBatch } from '../lib/mail/index.js'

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
  await ensureForConfig(JSON.parse(CONFIG))
})

const CONFIG = JSON.stringify({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console', replyTo: 'hello@example.org' },
  events: [
    { slug: 'summit', type: 'conference', title: 'Example Summit', start: '2027-03-06', modules: { checkin: true } },
    { slug: 'evening', type: 'meetup', title: 'An Evening', start: '2027-04-01', modules: { checkin: false } },
  ],
})
const TEMPLATE = 'subject: See you at {{event_title}}\n\nHi {{first_name}},\n\nYour pass: {{pass_url}}\n\nLeave: {{unsubscribe_url}}\n'

const saved = {}
const ENV = ['COMMUNITY_CONFIG_JSON', 'BADGE_SECRET', 'MAIL_PROVIDER', 'DATABASE_URL', 'RESEND_API_KEY']
const realFetch = globalThis.fetch
let dir
let printed
let realLog
beforeEach(async () => {
  for (const k of ENV) saved[k] = process.env[k]
  process.env.COMMUNITY_CONFIG_JSON = CONFIG
  process.env.BADGE_SECRET = 'a-test-secret-of-enough-length'
  delete process.env.MAIL_PROVIDER
  delete process.env.DATABASE_URL
  await pg.exec('delete from checkins; delete from registrations; delete from mail_sends; delete from mail_optouts')
  dir = mkdtempSync(join(tmpdir(), 'community-send-'))
  mkdirSync(join(dir, 'templates'))
  writeFileSync(join(dir, 'templates', 'reminder.txt'), TEMPLATE)
  // The console provider prints each message it "sends"; counting its TO lines
  // counts what actually went out.
  printed = []
  realLog = console.log
  console.log = (...a) => printed.push(a.join(' '))
})
afterEach(() => {
  console.log = realLog
  globalThis.fetch = realFetch
  rmSync(dir, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const io = () => { const lines = []; const errors = []; return { cwd: dir, lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
const sentCount = () => printed.filter((l) => /\nTO {6}/.test(l)).length
const passUrlSig = (id) => passUrl('https://example.org', id).split('&s=')[1]
const ledger = async () => (await pg.query('select kind, recipient_key from mail_sends order by recipient_key')).rows
const register = (email, name, slug = 'summit') =>
  pg.query('insert into registrations (email, name, event_slug) values ($1, $2, $3) returning id', [email, name, slug])
const three = async () => {
  await register('asha@example.org', 'ASHA RAO')
  await register('bala@example.org', 'bala k')
  await register('chitra@example.org', 'Chitra')
}
const args = (...extra) => ['send', '--event', 'summit', '--template', 'reminder', '--to', 'registered', ...extra]

// The provider's HTTP API, answered by a stub. Resend batches at 100. The
// config is switched to a real-looking sender too: a real provider will not
// send from a placeholder address.
const SENDING_CONFIG = JSON.stringify({
  ...JSON.parse(CONFIG),
  mail: { from: 'Example <hello@send.example.org>', provider: 'resend', replyTo: 'hello@send.example.org' },
})
const resend = (answer = (body) => ({ json: { data: body.map((_, i) => ({ id: `em_${i}` })) } })) => {
  process.env.COMMUNITY_CONFIG_JSON = SENDING_CONFIG
  process.env.RESEND_API_KEY = 're_test'
  const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    const { status = 200, json } = answer(body, calls.length)
    return { status, ok: status < 400, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  return calls
}
// Every address the stubbed provider was handed, across calls.
const handed = (calls) => calls.flatMap((c) => [].concat(c).flatMap((m) => m.to))

test('a dry run sends nothing and writes one preview', async () => {
  await three()
  const t = io()
  assert.equal(await main(args(), t), 0, t.errors.join('\n'))
  const out = t.lines.join('\n')
  assert.match(out, /^3 will get "See you at Example Summit" via console \(0 already sent, 0 opted out, of 3 in registered\)\.$/m)
  assert.doesNotMatch(out, /@example\.org|ASHA|bala|Chitra/i)
  assert.equal(sentCount(), 0)
  assert.deepEqual(await ledger(), [])
  const path = join(dir, '.data', 'previews', 'summit-reminder.txt')
  assert.ok(existsSync(path))
  assert.match(out, new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*one recipient's address`))
  const preview = readFileSync(path, 'utf8')
  assert.match(preview, /^From: Example <hello@example\.org>$/m)
  assert.match(preview, /^To: asha@example\.org$/m)
  assert.match(preview, /^Subject: See you at Example Summit$/m)
  assert.match(preview, /^List-Unsubscribe: <https:\/\/example\.org\/unsubscribe\?/m)
  assert.match(preview, /^Hi Asha,$/m)
  assert.match(preview, /Your pass: https:\/\/example\.org\/pass\?r=\d+&s=[0-9a-f]{16}/)
  assert.match(preview, /Leave: https:\/\/example\.org\/unsubscribe\?e=/)
})

test('--send without --confirm refuses', async () => {
  await three()
  resend()
  const t = io()
  assert.equal(await main(args('--send'), t), 1)
  assert.match(t.errors.join('\n'), /^--confirm must be 3, the number right now\.$/m)
  assert.equal(sentCount(), 0)
  assert.deepEqual(await ledger(), [])
})

test('a registration arriving after the dry run makes the old confirm stale', async () => {
  await three()
  const calls = resend()
  const dry = io()
  assert.equal(await main(args(), dry), 0)
  assert.match(dry.lines.join('\n'), /^3 will get/m)
  await register('deepa@example.org', 'Deepa')
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '3'), t), 1)
  assert.match(t.errors.join('\n'), /^--confirm must be 4, the number right now\.$/m)
  assert.equal(calls.length, 0)
  assert.deepEqual(await ledger(), [])
})

test('a second send skips everyone already sent', async () => {
  await three()
  const calls = resend()
  const a = io()
  assert.equal(await main(args('--send', '--confirm', '3'), a), 0, a.errors.join('\n'))
  assert.ok(a.lines.includes('Sent 3 of 3 via resend. Failed 0.'), a.lines.join('\n'))
  assert.equal(handed(calls).length, 3)
  assert.deepEqual((await ledger()).map((r) => [r.kind, r.recipient_key]), [
    ['summit:reminder', 'asha@example.org'], ['summit:reminder', 'bala@example.org'], ['summit:reminder', 'chitra@example.org'],
  ])

  await register('deepa@example.org', 'Deepa')
  const dry = io()
  assert.equal(await main(args(), dry), 0)
  assert.match(dry.lines.join('\n'), /^1 will get "See you at Example Summit" via resend \(3 already sent, 0 opted out, of 4 in registered\)\.$/m)
  const b = io()
  assert.equal(await main(args('--send', '--confirm', '1'), b), 0, b.errors.join('\n'))
  assert.ok(b.lines.includes('Sent 1 of 1 via resend. Failed 0.'))
  assert.deepEqual(handed(calls), ['asha@example.org', 'bala@example.org', 'chitra@example.org', 'deepa@example.org'])
})

test('opted-out addresses are counted and not sent', async () => {
  await three()
  await pg.query("insert into mail_optouts (email, source) values ('bala@example.org', 'test')")
  const calls = resend()
  const dry = io()
  assert.equal(await main(args(), dry), 0)
  assert.match(dry.lines.join('\n'), /^2 will get "See you at Example Summit" via resend \(0 already sent, 1 opted out, of 3 in registered\)\.$/m)
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '2'), t), 0, t.errors.join('\n'))
  assert.ok(t.lines.includes('Sent 2 of 2 via resend. Failed 0.'))
  assert.deepEqual(handed(calls), ['asha@example.org', 'chitra@example.org'])
  assert.deepEqual((await ledger()).map((r) => r.recipient_key), ['asha@example.org', 'chitra@example.org'])
})

test('C1: --send with the console provider refuses: console prints, it does not send', async () => {
  await three()
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '3'), t), 1)
  const said = t.errors.join('\n')
  assert.match(said, /provider is console, which prints each message here instead of sending it/)
  assert.match(said, /Set mail\.provider in community\.config\.js to resend, usesend or smtp/)
  assert.equal(sentCount(), 0)
  assert.deepEqual(await ledger(), [])

  // An .env (or environment) MAIL_PROVIDER=console is named as the reason.
  process.env.COMMUNITY_CONFIG_JSON = SENDING_CONFIG
  process.env.MAIL_PROVIDER = 'console'
  const env = io()
  assert.equal(await main(args('--send', '--confirm', '3'), env), 1)
  assert.match(env.errors.join('\n'), /MAIL_PROVIDER=console is set .* overrides mail\.provider/)
  assert.deepEqual(await ledger(), [])
})

test('C1: a console "send" is never written to the ledger, on either path', async () => {
  const { send: sendOne } = await import('../lib/mail/index.js')
  const one = await sendOne({ to: 'asha@example.org', subject: 'Hi', text: 'Hello' }, { once: { kind: 'c1', key: 'asha@example.org' } })
  assert.ok(one.id)
  assert.equal(one.provider, 'console')
  const batch = await sendBatch([{ to: 'bala@example.org', subject: 'Hi', text: 'Hello', once: { kind: 'c1', key: 'bala@example.org' } }])
  assert.equal(batch.sent, 1)
  assert.equal(sentCount(), 2)
  assert.deepEqual(await ledger(), [], 'a terminal print must not block the real send later')
})

test('an unknown placeholder fails before sending', async () => {
  await three()
  writeFileSync(join(dir, 'templates', 'reminder.txt'), 'subject: Hello\n\nHi {{first_name}}, your seat is {{seat_number}}.\n')
  for (const extra of [[], ['--send', '--confirm', '3']]) {
    const t = io()
    assert.equal(await main(args(...extra), t), 1)
    assert.match(t.errors.join('\n'), /\{\{seat_number\}\}/)
  }
  assert.equal(sentCount(), 0)
  assert.deepEqual(await ledger(), [])
  assert.ok(!existsSync(join(dir, '.data', 'previews', 'summit-reminder.txt')))
})

test('--test sends one copy, marked, to that address only, and records nothing', async () => {
  await three()
  const t = io()
  assert.equal(await main(args('--test', 'organiser@example.org'), t), 0, t.errors.join('\n'))
  assert.equal(sentCount(), 1)
  const shown = printed.join('\n')
  assert.match(shown, /TO {6}organiser@example\.org/)
  assert.match(shown, /SUBJECT \[TEST\] See you at Example Summit/)
  assert.doesNotMatch(shown, /TO {6}(asha|bala|chitra)@/)
  assert.deepEqual(await ledger(), [])
})

test('a test copy carries no real attendee\'s details', async () => {
  await three()
  const t = io()
  assert.equal(await main(args('--test', 'organiser@example.org'), t), 0, t.errors.join('\n'))
  const shown = printed.join('\n')
  assert.match(shown, /^Hi there,$/m)
  assert.doesNotMatch(shown, /asha|bala|chitra/i)
  const pass = shown.match(/Your pass: (\S+)/)[1]
  assert.match(pass, /sample/)
  const u = new URL(pass)
  assert.equal(passValid(u.searchParams.get('r'), u.searchParams.get('s')), false)
  const { rows } = await pg.query('select id from registrations')
  for (const { id } of rows) assert.ok(!pass.includes(passUrlSig(id)), 'no real pass signature')
  // The way out is the test address's own, never an attendee's.
  assert.match(shown, /Leave: https:\/\/example\.org\/unsubscribe\?e=b3JnYW5pc2VyQGV4YW1wbGUub3Jn&/)
})

test('--test to an opted-out address is refused', async () => {
  await three()
  await pg.query("insert into mail_optouts (email, source) values ('organiser@example.org', 'test')")
  const t = io()
  assert.equal(await main(args('--test', 'organiser@example.org'), t), 1)
  assert.match(t.errors.join('\n'), /organiser@example\.org has opted out/)
  assert.equal(sentCount(), 0)
})

test('the dry-run line names nobody, even when the subject has their name in it', async () => {
  await three()
  writeFileSync(join(dir, 'templates', 'reminder.txt'), 'subject: {{first_name}}, see you at {{event_title}}\n\nHi {{first_name}}. {{unsubscribe_url}}\n')
  const t = io()
  assert.equal(await main(args(), t), 0, t.errors.join('\n'))
  const out = t.lines.join('\n')
  assert.match(out, /^3 will get "there, see you at Example Summit" via console \(/m)
  assert.doesNotMatch(out, /asha|bala|chitra/i)
  // The preview is the real message, and says so.
  assert.match(readFileSync(join(dir, '.data', 'previews', 'summit-reminder.txt'), 'utf8'), /^Subject: Asha, see you at Example Summit$/m)
})

test('someone opting out between the count and the send is reported', async () => {
  await three()
  const calls = resend()
  const t = io()
  t.beforeSend = () => pg.query("insert into mail_optouts (email, source) values ('bala@example.org', 'test')")
  assert.equal(await main(args('--send', '--confirm', '3'), t), 0, t.errors.join('\n'))
  assert.ok(t.lines.includes('Sent 2 of 3 via resend. Failed 0. 1 opted out since the dry run.'), t.lines.join('\n'))
  assert.equal(handed(calls).length, 2)
})

test('someone sent by another run between the count and the send is reported', async () => {
  await three()
  const calls = resend()
  const t = io()
  t.beforeSend = () => pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('summit:reminder', 'chitra@example.org', 'other-run')")
  assert.equal(await main(args('--send', '--confirm', '3'), t), 0, t.errors.join('\n'))
  assert.ok(t.lines.includes('Sent 2 of 3 via resend. Failed 0. 1 already sent by another run.'), t.lines.join('\n'))
  assert.equal(handed(calls).length, 2)
})

test('a provider that returns no id: nothing counts as sent, nothing is recorded', async () => {
  await three()
  resend((body) => ({ json: { data: body.map(() => ({})) } }))
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '3'), t), 1)
  assert.ok(t.lines.includes('Sent 0 of 3 via resend. Failed 3.'), t.lines.join('\n'))
  assert.doesNotMatch(t.lines.join('\n'), /@example\.org/)
  assert.deepEqual(await ledger(), [])
})

test('a provider that fails mid-batch: the sent are recorded, the rest reported unattempted', async () => {
  await pg.query("insert into registrations (email, name, event_slug) select 'p' || g || '@example.org', 'Person ' || g, 'summit' from generate_series(1, 101) g")
  let n = 0
  resend((body, call) => (call === 1
    ? { json: { data: body.map(() => ({ id: `em_${++n}` })) } }
    : { status: 400, json: { message: 'invalid request' } }))
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '101'), t), 1)
  const out = t.lines.join('\n')
  assert.ok(t.lines.includes('Sent 100 of 101 via resend. Failed 0.'), out)
  assert.match(out, /^1 of 101 were not attempted, because it stopped early: resend 400/m)
  const rows = await ledger()
  assert.equal(rows.length, 100)
  assert.ok(!rows.some((r) => r.recipient_key === 'p101@example.org'))
})

test('checked-in and not-checked-in split the registrations', async () => {
  await three()
  const { rows: [{ id }] } = await pg.query("select id from registrations where email = 'bala@example.org'")
  await pg.query("insert into checkins (registration_id, event_slug, desk) values ($1, 'summit', 'door')", [id])
  assert.deepEqual((await segment('summit', 'checked-in')).map((r) => r.email), ['bala@example.org'])
  assert.deepEqual((await segment('summit', 'not-checked-in')).map((r) => r.email), ['asha@example.org', 'chitra@example.org'])
  const t = io()
  assert.equal(await main(['send', '--event', 'summit', '--template', 'reminder', '--to', 'checked-in'], t), 0, t.errors.join('\n'))
  assert.match(t.lines.join('\n'), /^1 will get .* of 1 in checked-in\)\.$/m)
})

test('a segment is distinct by address, whatever its case', async () => {
  await three()
  await register('ASHA@example.org', 'Asha again')
  await register('asha@example.org', 'Other event', 'evening')
  assert.deepEqual((await segment('summit', 'registered')).map((r) => r.email.toLowerCase()),
    ['asha@example.org', 'bala@example.org', 'chitra@example.org'])
})

test('a check-in segment for an event without check-in refuses', async () => {
  await register('asha@example.org', 'Asha', 'evening')
  writeFileSync(join(dir, 'templates', 'plain.txt'), 'subject: Hello\n\nHi {{first_name}}. {{unsubscribe_url}}\n')
  for (const to of ['checked-in', 'not-checked-in']) {
    const t = io()
    assert.equal(await main(['send', '--event', 'evening', '--template', 'plain', '--to', to], t), 1)
    assert.match(t.errors.join('\n'), /check-in is off for evening/)
  }
})

test('usage errors exit 2', async () => {
  for (const argv of [
    ['send', '--event', 'summit', '--template', 'reminder'],
    ['send', '--event', 'summit', '--template', 'reminder', '--to', 'everyone'],
    ['send', '--event', 'summit', '--template', '../secrets', '--to', 'registered'],
    [...args('--test', 'organiser@example.org', '--send', '--confirm', '0')],
  ]) {
    const t = io()
    assert.equal(await main(argv, t), 2, argv.join(' '))
  }
})

test('first_name is the first word, title-cased only when shouted or whispered', () => {
  assert.equal(firstName('ARUL KUMAR'), 'Arul')
  assert.equal(firstName('bala k'), 'Bala')
  assert.equal(firstName('McKenzie Rao'), 'McKenzie')
  assert.equal(firstName('anne-marie'), 'Anne-Marie')
  assert.equal(firstName('  '), 'there')
  assert.equal(firstName(null), 'there')
})

// The README's walkthrough: `send --template reminder` with no template of the
// project's own, so the one shipped with community-agent is what is read.
test('the shipped reminder template dry-runs cleanly, as the README shows', async () => {
  await three()
  rmSync(join(dir, 'templates'), { recursive: true, force: true })
  const t = io()
  assert.equal(await main(args(), t), 0, t.errors.join('\n'))
  const out = t.lines.join('\n')
  assert.match(out, /^3 will get "See you at Example Summit" via console \(0 already sent, 0 opted out, of 3 in registered\)\.$/m)
  const preview = readFileSync(join(dir, '.data', 'previews', 'summit-reminder.txt'), 'utf8')
  assert.match(preview, /^Hi Asha,$/m)
  assert.match(preview, /https:\/\/example\.org\/pass\?r=\d+&s=[0-9a-f]{16}/)
  assert.match(preview, /https:\/\/example\.org\/unsubscribe\?e=/)
  assert.doesNotMatch(preview, /\{\{/)
  assert.equal(sentCount(), 0)
})

// I7. passUrl() is null without a usable BADGE_SECRET, and {{pass_url}} then
// filled in as nothing: a message saying "Your pass:" and a blank.
test('I7: a {{pass_url}} template with no usable BADGE_SECRET is refused before anything, dry run included', async () => {
  await three()
  for (const secret of [undefined, 'too-short']) {
    if (secret === undefined) Reflect.deleteProperty(process.env, 'BADGE_SECRET')
    else process.env.BADGE_SECRET = secret
    for (const extra of [[], ['--send', '--confirm', '3']]) {
      const t = io()
      assert.equal(await main(args(...extra), t), 1, `${secret} ${extra.join(' ')}`)
      const said = t.errors.join('\n')
      assert.match(said, /uses \{\{pass_url\}\}, but no door pass can be signed/)
      assert.match(said, /BADGE_SECRET must be set to at least 16 characters/)
      assert.match(said, /npm run key:check/)
      assert.deepEqual(t.lines, [], 'no count, no preview line')
    }
  }
  assert.equal(sentCount(), 0)
  assert.deepEqual(await ledger(), [])
  assert.ok(!existsSync(join(dir, '.data', 'previews', 'summit-reminder.txt')))
})

// I9. The segment was distinct on address and carried only the first
// registration, so a buyer of three tickets got one pass for three people.
test('I9: an address holding three registrations gets one message listing every pass', async () => {
  const ids = []
  for (const name of ['Asha Rao', 'Asha guest one', 'Asha guest two']) ids.push((await register('asha@example.org', name)).rows[0].id)
  await register('bala@example.org', 'Bala K')

  const seg = await segment('summit', 'registered')
  assert.deepEqual(seg.map((r) => [r.email, r.registrationIds]), [
    ['asha@example.org', ids.map(String)],
    ['bala@example.org', [seg[1].registrationId]],
  ])

  const calls = resend()
  const dry = io()
  assert.equal(await main(args(), dry), 0, dry.errors.join('\n'))
  const out = dry.lines.join('\n')
  assert.match(out, /^2 will get "See you at Example Summit" via resend \(0 already sent, 0 opted out, of 2 in registered\)\.$/m)
  assert.match(out, /^1 of 2 addresses hold more than one pass; their message lists every pass\.$/m)
  const preview = readFileSync(join(dir, '.data', 'previews', 'summit-reminder.txt'), 'utf8')
  for (const [i, id] of ids.entries()) {
    assert.ok(preview.includes(`Pass ${i + 1} of 3: ${passUrl('https://example.org', id)}`), `pass ${i + 1}`)
  }

  const t = io()
  assert.equal(await main(args('--send', '--confirm', '2'), t), 0, t.errors.join('\n'))
  const sent = calls.flat()
  assert.deepEqual(sent.map((m) => m.to), [['asha@example.org'], ['bala@example.org']], 'one message per address')
  assert.equal((sent[0].text.match(/Pass \d of 3: https:\/\/example\.org\/pass\?r=/g) || []).length, 3)
  assert.match(sent[1].text, /Your pass: https:\/\/example\.org\/pass\?r=\d+&s=/)
  assert.doesNotMatch(sent[1].text, /Pass 1 of/)
  assert.deepEqual((await ledger()).map((r) => r.recipient_key), ['asha@example.org', 'bala@example.org'], 'the ledger stays per address')
})

// m4. init writes a localhost site.url and a hello@example.org sender. With a
// real provider switched on, those would go to real inboxes.
test('m4: --send with a real provider refuses a localhost site.url or an example.org/.com sender, naming each', async () => {
  await three()
  const calls = resend()
  const real = JSON.parse(SENDING_CONFIG)
  for (const [site, from, want] of [
    ['http://localhost:3000', 'Example <hello@send.example.org>', [/site\.url is http:\/\/localhost:3000/]],
    ['http://127.0.0.1:3000', 'Example <hello@send.example.org>', [/site\.url is http:\/\/127\.0\.0\.1:3000/]],
    ['https://example.org', 'Example <hello@example.org>', [/mail\.from is hello@example\.org, a placeholder domain/]],
    ['https://example.org', 'hello@example.com', [/mail\.from is hello@example\.com/]],
    ['http://localhost:3000', 'Example <hello@example.org>', [/site\.url is/, /mail\.from is/]],
  ]) {
    process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({ ...real, site: { ...real.site, url: site }, mail: { ...real.mail, from } })
    const t = io()
    assert.equal(await main(args('--send', '--confirm', '3'), t), 1, `${site} ${from}`)
    const said = t.errors.join('\n')
    assert.match(said, /^--send would mail real people from a setup still using placeholders: /)
    for (const w of want) assert.match(said, w)
  }
  assert.equal(calls.length, 0)
  assert.deepEqual(await ledger(), [])
  // The dry run still works, so the count can be seen while fixing it.
  const dry = io()
  assert.equal(await main(args(), dry), 0, dry.errors.join('\n'))
})

// ── Task 9: speakers and volunteers as segments ─────────────────────────────
test('a {{pass_url}} template sent to volunteers is refused before counting', async () => {
  writeFileSync(join(dir, 'templates', 'bad.txt'), 'subject: Hi\n\nPass: {{pass_url}}\n')
  await three()
  const t = io()
  assert.equal(await main(['send', '--event', 'summit', '--template', 'bad', '--to', 'volunteers'], t), 1)
  assert.match(t.errors.join('\n'), /\{\{pass_url\}\}/)
  assert.equal(sentCount(), 0)
  assert.doesNotMatch(t.lines.join('\n'), /will get/)
})

test('the registration segments still refuse speaker placeholders', async () => {
  writeFileSync(join(dir, 'templates', 'bad.txt'), 'subject: Hi\n\n{{session_title}}\n')
  await three()
  const t = io()
  assert.equal(await main(['send', '--event', 'summit', '--template', 'bad', '--to', 'registered'], t), 1)
  assert.match(t.errors.join('\n'), /\{\{session_title\}\}/)
})

// ── Badge and album links ───────────────────────────────────────────────────
const BADGE_TEMPLATE = 'subject: Your {{event_title}} badge\n\nHi {{first_name}},\n\nPhotos: {{album_url}}\nBadge: {{badge_url}}\n\nLeave: {{unsubscribe_url}}\n'
const withEvent = (over) => {
  const base = JSON.parse(CONFIG)
  base.events[0] = { ...base.events[0], ...over, modules: { ...base.events[0].modules, badges: true, ...over.modules } }
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(base)
}
const badgeArgs = (to) => ['send', '--event', 'summit', '--template', 'badge', '--to', to]
const previewText = () => readFileSync(join(dir, '.data', 'previews', 'summit-badge.txt'), 'utf8')

test('badge_url for speakers uses badges.speaker', async () => {
  writeFileSync(join(dir, 'templates', 'badge.txt'), BADGE_TEMPLATE)
  withEvent({
    album: 'https://photos.example.org/summit',
    badges: { attendee: 'https://badges.example.org/attendee', speaker: 'https://badges.example.org/speaker', volunteer: 'https://badges.example.org/volunteer' },
  })
  await pg.exec(`
    insert into halls (event_slug, key, name) values ('summit', 'main', 'Main Hall');
    insert into sessions (event_slug, key, hall_key, starts_at, ends_at, title) values ('summit', 's1', 'main', '2027-03-06T04:00:00Z', '2027-03-06T04:30:00Z', 'A Talk');
    insert into speakers (event_slug, key, name, email) values ('summit', 'sp1', 'Farid Khan', 'farid@example.org');
    insert into session_speakers (event_slug, session_key, speaker_key) values ('summit', 's1', 'sp1')`)
  try {
    const t = io()
    assert.equal(await main(badgeArgs('speakers'), t), 0, t.errors.join('\n'))
    assert.match(t.lines.join('\n'), /^1 will get /m)
    const text = previewText()
    assert.match(text, /^Badge: https:\/\/badges\.example\.org\/speaker$/m)
    assert.match(text, /^Photos: https:\/\/photos\.example\.org\/summit$/m)

    await three()
    const u = io()
    assert.equal(await main(badgeArgs('registered'), u), 0, u.errors.join('\n'))
    assert.match(previewText(), /^Badge: https:\/\/badges\.example\.org\/attendee$/m)
  } finally {
    await pg.exec("delete from session_speakers; delete from speakers; delete from sessions; delete from halls")
  }
})

test('a speaker with no badges.speaker falls back to badges.attendee', async () => {
  writeFileSync(join(dir, 'templates', 'badge.txt'), BADGE_TEMPLATE)
  withEvent({ album: 'https://photos.example.org/summit', badges: { attendee: 'https://badges.example.org/attendee' } })
  await pg.exec(`
    insert into halls (event_slug, key, name) values ('summit', 'main', 'Main Hall');
    insert into sessions (event_slug, key, hall_key, starts_at, ends_at, title) values ('summit', 's1', 'main', '2027-03-06T04:00:00Z', '2027-03-06T04:30:00Z', 'A Talk');
    insert into speakers (event_slug, key, name, email) values ('summit', 'sp1', 'Farid Khan', 'farid@example.org');
    insert into session_speakers (event_slug, session_key, speaker_key) values ('summit', 's1', 'sp1')`)
  try {
    const t = io()
    assert.equal(await main(badgeArgs('speakers'), t), 0, t.errors.join('\n'))
    assert.match(previewText(), /^Badge: https:\/\/badges\.example\.org\/attendee$/m)
  } finally {
    await pg.exec("delete from session_speakers; delete from speakers; delete from sessions; delete from halls")
  }
})

test('a badge send with no badges config is refused naming events[0].badges.attendee', async () => {
  writeFileSync(join(dir, 'templates', 'badge.txt'), BADGE_TEMPLATE)
  withEvent({ album: 'https://photos.example.org/summit' })
  await three()
  const t = io()
  assert.equal(await main(badgeArgs('registered'), t), 1)
  assert.match(t.errors.join('\n'), /events\[0\]\.badges\.attendee/)
  assert.doesNotMatch(t.lines.join('\n'), /will get/)
  assert.ok(!existsSync(join(dir, '.data', 'previews', 'summit-badge.txt')))
  const s = io()
  assert.equal(await main(badgeArgs('volunteers'), s), 1)
  assert.match(s.errors.join('\n'), /events\[0\]\.badges\.volunteer/)
})

test('an album send with no album config is refused naming events[0].album', async () => {
  writeFileSync(join(dir, 'templates', 'badge.txt'), BADGE_TEMPLATE)
  withEvent({ badges: { attendee: 'https://badges.example.org/attendee' } })
  await three()
  const t = io()
  assert.equal(await main(badgeArgs('registered'), t), 1)
  assert.match(t.errors.join('\n'), /events\[0\]\.album/)
})

test('a test copy of a badge email carries the real badge and album links', async () => {
  writeFileSync(join(dir, 'templates', 'badge.txt'), BADGE_TEMPLATE)
  withEvent({ album: 'https://photos.example.org/summit', badges: { attendee: 'https://badges.example.org/attendee' } })
  await three()
  const t = io()
  assert.equal(await main([...badgeArgs('registered'), '--test', 'me@example.org'], t), 0, t.errors.join('\n'))
  const out = printed.join('\n')
  assert.match(out, /Badge: https:\/\/badges\.example\.org\/attendee/)
  assert.match(out, /Photos: https:\/\/photos\.example\.org\/summit/)
})

test('{{certificate_urls}} belongs to `certificates`, and send says so', async () => {
  writeFileSync(join(dir, 'templates', 'cert.txt'), 'subject: Hi\n\n{{certificate_urls}}\n')
  await three()
  const t = io()
  assert.equal(await main(['send', '--event', 'summit', '--template', 'cert', '--to', 'registered'], t), 1)
  assert.match(t.errors.join('\n'), /certificate_urls.*community-agent certificates/s)
})

test('config rejects a badges or album value that is not a URL', async () => {
  withEvent({ album: 'not a url', badges: { attendee: 'https://badges.example.org/a', staff: 'https://x.example.org' } })
  writeFileSync(join(dir, 'templates', 'badge.txt'), BADGE_TEMPLATE)
  const t = io()
  assert.equal(await main(badgeArgs('registered'), t), 1)
  assert.match(t.errors.join('\n'), /events\[0\]\.album/)
  assert.match(t.errors.join('\n'), /events\[0\]\.badges\.staff/)
})

test('the shipped badge template sends as it is, with a plain heading', async () => {
  withEvent({ album: 'https://photos.example.org/summit', badges: { attendee: 'https://badges.example.org/attendee' } })
  await three()
  const t = io()
  assert.equal(await main(badgeArgs('registered'), t), 0, t.errors.join('\n'))
  const text = previewText()
  assert.match(text, /^Subject: Your Example Summit badge, and the photos$/m)
  assert.match(text, /^https:\/\/photos\.example\.org\/summit$/m)
  assert.match(text, /^https:\/\/badges\.example\.org\/attendee$/m)
  assert.doesNotMatch(text.split('\n\n')[0], /\}/)
})

test('{{badge_url}} with the badges feature off is refused naming the feature', async () => {
  writeFileSync(join(dir, 'templates', 'badge.txt'), BADGE_TEMPLATE)
  withEvent({ album: 'https://photos.example.org/summit', badges: { attendee: 'https://badges.example.org/attendee' }, modules: { badges: false } })
  await three()
  const t = io()
  assert.equal(await main(badgeArgs('registered'), t), 1)
  assert.match(t.errors.join('\n'), /badges feature is off/)
  assert.match(t.errors.join('\n'), /badges: true/)
})
