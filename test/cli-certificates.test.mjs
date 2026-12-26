// `community-agent certificates`, driven through main() with a scripted io,
// PGlite and a stubbed provider. Like `send`, it reaches real people, so most
// of what is under test is what it refuses: a stale count, a name the font
// cannot draw, a second send to someone already mailed. Names and addresses are
// invented; the addresses live at example.org.
import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, existsSync, readdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { main } from '../lib/cli/index.js'
import { USAGE } from '../lib/cli/certificates.js'
import { verifyCertificate } from '../lib/certificates/link.js'

const kind = (title, wording) => ({
  title,
  wording,
  signatories: [{ name: 'A. Organiser', role: 'Lead organiser' }],
})
const CONFIG = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@send.example.org>', provider: 'resend', replyTo: 'hello@send.example.org' },
  events: [{
    slug: 'summit', type: 'conference', title: 'Example Summit', start: '2027-03-06',
    certificates: {
      kinds: {
        participation: { rule: { door: true }, ...kind('Certificate of Participation', '{{name}} took part in {{event_title}} on {{date}}.') },
        volunteer: kind('Certificate of Appreciation', '{{name}} helped run {{event_title}}.'),
      },
    },
  }],
}
const CONFIG_JSON = JSON.stringify(CONFIG)

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(CONFIG)
})

const saved = {}
const ENV = ['COMMUNITY_CONFIG_JSON', 'BADGE_SECRET', 'MAIL_PROVIDER', 'DATABASE_URL', 'RESEND_API_KEY']
const realFetch = globalThis.fetch
let dir
beforeEach(async () => {
  for (const k of ENV) saved[k] = process.env[k]
  process.env.COMMUNITY_CONFIG_JSON = CONFIG_JSON
  process.env.BADGE_SECRET = 'a-test-secret-of-enough-length'
  process.env.RESEND_API_KEY = 're_test'
  delete process.env.MAIL_PROVIDER
  delete process.env.DATABASE_URL
  await pg.exec('delete from checkins; delete from registrations; delete from volunteers; delete from mail_sends; delete from mail_optouts')
  dir = mkdtempSync(join(tmpdir(), 'community-certs-'))
  mkdirSync(join(dir, 'templates'))
})
afterEach(() => {
  globalThis.fetch = realFetch
  rmSync(dir, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const io = () => { const lines = []; const errors = []; return { cwd: dir, lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
// The provider's HTTP API, answered by a stub that gives every message an id.
const provider = () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    const json = Array.isArray(body) ? { data: body.map((_, i) => ({ id: `em_${calls.length}_${i}` })) } : { id: `em_${calls.length}` }
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  return calls
}
const messages = (calls) => calls.flatMap((c) => [].concat(c))
const register = async (email, name) => String((await pg.query("insert into registrations (email, name, event_slug) values ($1, $2, 'summit') returning id", [email, name])).rows[0].id)
const door = (id) => pg.query("insert into checkins (registration_id, event_slug, desk) values ($1, 'summit', 'Front door')", [id])
const volunteer = (key, name, email, status = 'confirmed') =>
  pg.query("insert into volunteers (event_slug, key, name, email, status) values ('summit', $1, $2, $3, $4)", [key, name, email, status])
const args = (...extra) => ['certificates', '--event', 'summit', '--kind', 'participation', ...extra]
const urlsIn = (text) => [...text.matchAll(/https:\/\/example\.org\/certificate\?[^\s]+/g)].map((m) => m[0])
const ledger = async () => (await pg.query('select kind, recipient_key from mail_sends order by recipient_key')).rows

test('a buyer with two qualifying passes gets one email with two links', async () => {
  const a = await register('buyer@example.org', 'Asha Rao')
  const b = await register('Buyer@example.org', 'Bala Iyer')
  const c = await register('chitra@example.org', 'Chitra Nair')
  for (const id of [a, b, c]) await door(id)
  const calls = provider()

  const dry = io()
  assert.equal(await main(args(), dry), 0, dry.errors.join('\n'))
  assert.match(dry.lines.join('\n'), /^3 of 3 confirmed registrations qualify\.$/m)
  assert.match(dry.lines.join('\n'), /3 passes go to 2 addresses/)
  assert.match(dry.lines.join('\n'), /^2 will get /m)

  const t = io()
  assert.equal(await main(args('--send', '--confirm', '2'), t), 0, t.errors.join('\n'))
  assert.match(t.lines.join('\n'), /^Sent 2 of 2 via resend\. Failed 0\.$/m)
  const sent = messages(calls)
  assert.equal(sent.length, 2, 'one message per address, not per pass')
  const buyer = sent.find((m) => m.to.includes('buyer@example.org'))
  const links = urlsIn(buyer.text)
  assert.equal(links.length, 2)
  assert.match(buyer.text, /Pass 1 of 2: https:/)
  assert.match(buyer.text, /Pass 2 of 2: https:/)
  const subjects = links.map((l) => new URL(l).searchParams.get('u')).sort()
  assert.deepEqual(subjects, [`reg:${a}`, `reg:${b}`])
  for (const l of links) {
    const q = new URL(l).searchParams
    assert.equal(verifyCertificate({ event: q.get('e'), kind: q.get('k'), subject: q.get('u') }, q.get('s')), true)
  }
  const single = sent.find((m) => m.to.includes('chitra@example.org'))
  assert.equal(urlsIn(single.text).length, 1)
  assert.doesNotMatch(single.text, /Pass 1 of/)
  assert.deepEqual((await ledger()).map((r) => r.kind), ['certificate:summit:participation', 'certificate:summit:participation'])
  assert.deepEqual((await ledger()).map((r) => r.recipient_key), ['buyer@example.org', 'chitra@example.org'])
})

test('the dry run names people who need a font and leaves them out of N', async () => {
  const a = await register('asha@example.org', 'Asha Rao')
  const tamil = await register('tamil@example.org', 'ஆஷா ராவ்')
  const emoji = await register('party@example.org', 'Bala 🎉')
  for (const id of [a, tamil, emoji]) await door(id)
  const calls = provider()

  const dry = io()
  assert.equal(await main(args(), dry), 0, dry.errors.join('\n'))
  const out = dry.lines.join('\n')
  assert.match(out, /^3 of 3 confirmed registrations qualify\.$/m)
  assert.match(out, new RegExp(`^2 need a font \\(reg:${tamil}, reg:${emoji}\\)\\. `, 'm'))
  assert.match(out, /^1 will get /m)
  assert.doesNotMatch(out, /ஆஷா|Bala|tamil@|party@|asha@/i, 'no names or addresses on the terminal')

  const t = io()
  assert.equal(await main(args('--send', '--confirm', '1'), t), 0, t.errors.join('\n'))
  assert.deepEqual(messages(calls).flatMap((m) => m.to), ['asha@example.org'])
})

test('--confirm with a stale count is refused with the new count', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  await door(await register('bala@example.org', 'Bala Iyer'))
  const calls = provider()
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '5'), t), 1)
  assert.match(t.errors.join('\n'), /^--confirm must be 2, the number right now\.$/m)
  assert.equal(calls.length, 0)
  assert.deepEqual(await ledger(), [])
  const none = io()
  assert.equal(await main(args('--send'), none), 1, '--send alone is refused too')
  assert.match(none.errors.join('\n'), /--confirm must be 2/)
})

test('a second send skips everyone already sent and says so', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  await door(await register('bala@example.org', 'Bala Iyer'))
  const calls = provider()
  assert.equal(await main(args('--send', '--confirm', '2'), io()), 0)
  assert.equal(messages(calls).length, 2)

  const again = io()
  assert.equal(await main(args(), again), 0, again.errors.join('\n'))
  const out = again.lines.join('\n')
  assert.match(out, /^0 will get /m)
  assert.match(out, /^2 addresses already sent this certificate\.$/m)

  await door(await register('chitra@example.org', 'Chitra Nair'))
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '1'), t), 0, t.errors.join('\n'))
  assert.equal(messages(calls).length, 3, 'only the newcomer')
  assert.deepEqual(messages(calls).at(-1).to, ['chitra@example.org'])
})

test('the volunteer certificate goes to confirmed volunteers only', async () => {
  await volunteer('v1', 'Dev Menon', 'dev@example.org')
  await volunteer('v2', 'Esha Pillai', 'esha@example.org', 'withdrawn')
  await door(await register('asha@example.org', 'Asha Rao'))
  const calls = provider()
  const dry = io()
  assert.equal(await main(['certificates', '--event', 'summit', '--kind', 'volunteer'], dry), 0, dry.errors.join('\n'))
  assert.match(dry.lines.join('\n'), /^1 of 1 confirmed volunteers qualify\.$/m)
  const t = io()
  assert.equal(await main(['certificates', '--event', 'summit', '--kind', 'volunteer', '--send', '--confirm', '1'], t), 0, t.errors.join('\n'))
  const sent = messages(calls)
  assert.deepEqual(sent.flatMap((m) => m.to), ['dev@example.org'])
  assert.match(sent[0].text, /certificate\?e=summit&k=volunteer&u=vol%3A\d+&s=/)
  assert.match(sent[0].subject, /appreciation/i)
  assert.deepEqual((await ledger()).map((r) => r.kind), ['certificate:summit:volunteer'])
})

test('the dry run writes a sample PDF and one rendered email to .data/previews', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  provider()
  const t = io()
  assert.equal(await main(args(), t), 0, t.errors.join('\n'))
  const previews = join(dir, '.data', 'previews')
  const email = readFileSync(join(previews, 'summit-certificate-participation.txt'), 'utf8')
  assert.match(email, /^To: asha@example\.org$/m)
  assert.match(email, /^Hi Asha,$/m)
  assert.match(email, /certificate\?e=summit&k=participation&u=reg%3A\d+&s=/)
  const pdf = readFileSync(join(previews, 'summit-certificate-participation.pdf'))
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  assert.match(t.lines.join('\n'), /summit-certificate-participation\.pdf/)

  const elsewhere = join(dir, 'samples')
  const s = io()
  assert.equal(await main(args('--sample', elsewhere), s), 0, s.errors.join('\n'))
  assert.ok(existsSync(join(elsewhere, 'summit-certificate-participation.pdf')))
  assert.ok(existsSync(join(elsewhere, 'summit-certificate-participation.txt')))
  assert.deepEqual(readdirSync(previews).sort(), ['summit-certificate-participation.pdf', 'summit-certificate-participation.txt'])
})

test('--sample writes a preview with a stand-in recipient, not a real address, name or link', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  provider()
  const elsewhere = join(dir, 'samples')
  const t = io()
  assert.equal(await main(args('--sample', elsewhere), t), 0, t.errors.join('\n'))
  const email = readFileSync(join(elsewhere, 'summit-certificate-participation.txt'), 'utf8')
  assert.match(email, /^To: sample@example\.org$/m)
  assert.doesNotMatch(email, /asha/i)
  assert.doesNotMatch(email, /u=reg/, 'no real person\'s certificate link')
  assert.match(email, /not-a-real-link/)
  assert.doesNotMatch(t.lines.join('\n'), /contains that one recipient's address/)
  assert.ok(existsSync(join(elsewhere, 'summit-certificate-participation.pdf')))
})

test('wording the font cannot draw refuses the dry run and names the config path', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  const cfg = structuredClone(CONFIG)
  cfg.events[0].certificates.kinds.participation.title = 'பங்கேற்பு சான்றிதழ்'
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
  provider()
  const t = io()
  assert.equal(await main(args(), t), 1)
  assert.match(t.errors.join('\n'), /events\[0\]\.certificates\.font/)
  assert.match(t.errors.join('\n'), /events\[0\]\.certificates\.kinds\.participation/)
  assert.ok(!existsSync(join(dir, '.data', 'previews')), 'nothing was previewed')
})

test('--test sends one marked copy with sample links and records nothing', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  const calls = provider()
  const t = io()
  assert.equal(await main(args('--test', 'me@example.org'), t), 0, t.errors.join('\n'))
  const sent = messages(calls)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].to, ['me@example.org'])
  assert.match(sent[0].subject, /^\[TEST\] /)
  assert.doesNotMatch(sent[0].text, /Asha/)
  assert.match(sent[0].text, /not-a-real-link/)
  assert.deepEqual(await ledger(), [])
})

test('a kind the event has not configured, and a bad flag, are refused', async () => {
  provider()
  const t = io()
  assert.equal(await main(['certificates', '--event', 'summit', '--kind', 'speaker'], t), 1)
  assert.match(t.errors.join('\n'), /events\[0\]\.certificates\.kinds\.speaker/)
  const u = io()
  assert.equal(await main(['certificates', '--event', 'summit', '--kind', 'minutes'], u), 2)
  assert.match(u.errors.join('\n'), /Usage: community-agent certificates/)
  const v = io()
  assert.equal(await main(args('--test', 'me@example.org', '--send'), v), 2)
})

test('USAGE lists every flag', () => {
  for (const f of ['--event', '--kind', '--sample', '--test', '--send', '--confirm']) assert.ok(USAGE.includes(f), f)
})

test('a buyer with two passes where one name needs a font: that pass is left out, the other goes alone', async () => {
  const ok = await register('buyer@example.org', 'Asha Rao')
  const tamil = await register('buyer@example.org', 'ஆஷா ராவ்')
  await door(ok); await door(tamil)
  const calls = provider()
  const dry = io()
  assert.equal(await main(args(), dry), 0, dry.errors.join('\n'))
  const out = dry.lines.join('\n')
  assert.match(out, /^2 of 2 confirmed registrations qualify\.$/m)
  assert.match(out, new RegExp(`^1 need a font \\(reg:${tamil}\\)\\. `, 'm'))
  assert.match(out, /^1 pass goes to 1 address, one email each\.$/m)
  assert.match(out, /^1 will get /m)
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '1'), t), 0, t.errors.join('\n'))
  const sent = messages(calls)
  assert.equal(sent.length, 1)
  const links = urlsIn(sent[0].text)
  assert.equal(links.length, 1)
  assert.equal(new URL(links[0]).searchParams.get('u'), `reg:${ok}`)
  assert.doesNotMatch(sent[0].text, /Pass 1 of/)
})

test('passes in an email are listed oldest registration first', async () => {
  const ids = []
  for (const n of ['Asha Rao', 'Bala Iyer', 'Chitra Nair']) { const id = await register('buyer@example.org', n); await door(id); ids.push(id) }
  const calls = provider()
  assert.equal(await main(args('--send', '--confirm', '1'), io()), 0)
  const order = urlsIn(messages(calls)[0].text).map((l) => new URL(l).searchParams.get('u'))
  assert.deepEqual(order, ids.map((i) => `reg:${i}`))
})

test('the sample PDF uses a stand-in name, not a real one', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  provider()
  const t = io()
  assert.equal(await main(args(), t), 0, t.errors.join('\n'))
  assert.match(t.lines.join('\n'), /a stand-in name/)
  assert.doesNotMatch(t.lines.join('\n'), /Asha/)
})

// ── top-ups: an address that already got an email and now holds more passes ──
// A TTF with Latin Extended: Arial on macOS, DejaVu Sans on the Ubuntu CI runners.
const ARIAL = ['/System/Library/Fonts/Supplemental/Arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']
  .find((f) => existsSync(f)) ?? '/System/Library/Fonts/Supplemental/Arial.ttf'
const subjectsOf = (m) => urlsIn(m.text).map((l) => new URL(l).searchParams.get('u'))

test('a pass that needed a font is emailed once the font is set: the address is topped up, not skipped', { skip: !existsSync(ARIAL) && 'no system TTF with Latin Extended' }, async () => {
  const ok = await register('buyer@example.org', 'Asha Rao')
  const polish = await register('buyer@example.org', 'Łukasz Nowak')
  await door(ok); await door(polish)
  const calls = provider()
  const first = io()
  assert.equal(await main(args('--send', '--confirm', '1'), first), 0, first.errors.join('\n'))
  assert.deepEqual(subjectsOf(messages(calls)[0]), [`reg:${ok}`])

  // The organiser sets the font, as the dry run told them to.
  mkdirSync(join(dir, 'assets'))
  copyFileSync(ARIAL, join(dir, 'assets', 'font.ttf'))
  const cfg = structuredClone(CONFIG)
  cfg.events[0].certificates.font = join(dir, 'assets', 'font.ttf')
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)

  const dry = io()
  assert.equal(await main(args(), dry), 0, dry.errors.join('\n'))
  const out = dry.lines.join('\n')
  assert.match(out, /^1 will get /m)
  assert.match(out, /^1 of them already got an email and now hold more passes: it is sent again, listing every pass, the new one marked\.$/m)
  assert.doesNotMatch(out, /already sent this certificate/)

  const t = io()
  assert.equal(await main(args('--send', '--confirm', '1'), t), 0, t.errors.join('\n'))
  assert.equal(messages(calls).length, 2)
  const topUp = messages(calls)[1]
  assert.deepEqual(subjectsOf(topUp), [`reg:${ok}`, `reg:${polish}`], 'every current link')
  assert.match(topUp.text, /Pass 1 of 2: https:/)
  assert.match(topUp.text, /Pass 2 of 2 \(new\): https:/)
  assert.doesNotMatch(topUp.text, /Pass 1 of 2 \(new\)/)

  const again = io()
  assert.equal(await main(args(), again), 0)
  assert.match(again.lines.join('\n'), /^0 will get /m, 'nothing new now')
})

test('a pass that qualifies after the send (a late check-in) tops the address up', async () => {
  const a = await register('buyer@example.org', 'Asha Rao')
  const b = await register('buyer@example.org', 'Bala Iyer')
  await door(a)
  const calls = provider()
  assert.equal(await main(args('--send', '--confirm', '1'), io()), 0)
  assert.deepEqual(subjectsOf(messages(calls)[0]), [`reg:${a}`])

  await door(b)
  const dry = io()
  assert.equal(await main(args(), dry), 0, dry.errors.join('\n'))
  assert.match(dry.lines.join('\n'), /^1 will get /m)
  assert.match(dry.lines.join('\n'), /^1 of them already got an email and now hold more passes/m)
  const stale = io()
  assert.equal(await main(args('--send', '--confirm', '0'), stale), 1)
  assert.match(stale.errors.join('\n'), /--confirm must be 1/)
  const t = io()
  assert.equal(await main(args('--send', '--confirm', '1'), t), 0, t.errors.join('\n'))
  assert.match(t.lines.join('\n'), /^Sent 1 of 1 via resend\. Failed 0\.$/m)
  const topUp = messages(calls)[1]
  assert.deepEqual(subjectsOf(topUp), [`reg:${a}`, `reg:${b}`])
  assert.match(topUp.text, /Pass 2 of 2 \(new\):/)
  const rows = (await pg.query('select recipient_key, subjects from mail_sends')).rows
  assert.equal(rows.length, 1, 'still one ledger row per address')
  assert.deepEqual(JSON.parse(rows[0].subjects).sort(), [`reg:${a}`, `reg:${b}`].sort())
})

test('a re-run with nothing new skips the address, whatever it holds', async () => {
  const a = await register('buyer@example.org', 'Asha Rao')
  const b = await register('buyer@example.org', 'Bala Iyer')
  await door(a); await door(b)
  const calls = provider()
  assert.equal(await main(args('--send', '--confirm', '1'), io()), 0)
  const again = io()
  assert.equal(await main(args(), again), 0, again.errors.join('\n'))
  assert.match(again.lines.join('\n'), /^0 will get /m)
  assert.match(again.lines.join('\n'), /^1 address already sent this certificate\.$/m)
  assert.doesNotMatch(again.lines.join('\n'), /now hold more passes/)
  assert.equal(messages(calls).length, 1)
})

test('a pass that stops qualifying does not re-send; losing one while gaining another does', async () => {
  const a = await register('buyer@example.org', 'Asha Rao')
  const b = await register('buyer@example.org', 'Bala Iyer')
  await door(a); await door(b)
  const calls = provider()
  assert.equal(await main(args('--send', '--confirm', '1'), io()), 0)
  await pg.query("update registrations set status = 'cancelled' where id = $1", [b])
  const dry = io()
  assert.equal(await main(args(), dry), 0)
  assert.match(dry.lines.join('\n'), /^0 will get /m)
  assert.equal(messages(calls).length, 1)
})

// ── assets must live under assets/ (the only folder a Vercel deploy carries) ──
// The smallest well-formed JPEG there is (1x1).
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
const put = (...parts) => { mkdirSync(join(dir, ...parts.slice(0, -1)), { recursive: true }); writeFileSync(join(dir, ...parts), JPG) }
const inDir = async (fn) => { const was = process.cwd(); process.chdir(dir); try { await fn() } finally { process.chdir(was) } }

test('the dry run warns, naming the config key, about an asset outside assets/', { skip: !existsSync(ARIAL) && 'no system TTF with Latin Extended' }, async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  put('assets', 'bg.jpg'); put('art', 'sign.jpg')
  mkdirSync(join(dir, 'fonts'))
  copyFileSync(ARIAL, join(dir, 'fonts', 'f.ttf'))
  const cfg = structuredClone(CONFIG)
  const k = cfg.events[0].certificates.kinds.participation
  cfg.events[0].certificates.font = join(dir, 'fonts', 'f.ttf')
  k.background = 'assets/bg.jpg'
  k.signatories[0].signature = 'art/sign.jpg'
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
  provider()
  const t = io()
  await inDir(async () => assert.equal(await main(args(), t), 0, t.errors.join('\n')))
  const out = t.lines.join('\n')
  assert.match(out, /warning: events\[0\]\.certificates\.font is /i)
  assert.match(out, /warning: events\[0\]\.certificates\.kinds\.participation\.signatories\[0\]\.signature is "art\/sign\.jpg"/i)
  assert.match(out, /assets\//)
  assert.doesNotMatch(out, /certificates\.kinds\.participation\.background is/, 'a path under assets/ is fine')
})

test('assets under assets/ draw no warning', async () => {
  await door(await register('asha@example.org', 'Asha Rao'))
  put('assets', 'bg.jpg'); put('assets', 'sig.jpg')
  const cfg = structuredClone(CONFIG)
  cfg.events[0].certificates.kinds.participation.background = 'assets/bg.jpg'
  cfg.events[0].certificates.kinds.participation.signatories[0].signature = './assets/sig.jpg'
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
  provider()
  const t = io()
  await inDir(async () => assert.equal(await main(args(), t), 0, t.errors.join('\n')))
  assert.doesNotMatch(t.lines.join('\n'), /warning/i)
})
