// mail_sends.subjects is added by setup (ensureMailModel); the server never
// runs setup. A database that has not re-run it must still send mail and
// confirm registrations, and `certificates --send` must refuse and say why.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { _setResolverForTests } from '../lib/email.js'

const CONFIG = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@send.example.org>', provider: 'resend', replyTo: 'hello@send.example.org' },
  events: [{
    slug: 'summit', type: 'conference', title: 'Example Summit', start: '2027-03-06',
    certificates: { kinds: { participation: { rule: { door: true }, title: 'Certificate', wording: '{{name}} took part in {{event_title}} on {{date}}.', signatories: [{ name: 'A. Organiser', role: 'Lead' }] } } },
  }],
}
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(CONFIG)
process.env.BADGE_SECRET = 'a-test-secret-of-enough-length'
process.env.RESEND_API_KEY = 're_test'
delete process.env.MAIL_PROVIDER
_setResolverForTests({ resolveMx: async () => [{ exchange: 'mx.test', priority: 10 }] })
const { ensureForConfig } = await import('../lib/schema.js')
const { send, sendBatch } = await import('../lib/mail/index.js')
const { alreadySent, recordSend, _resetSubjectsColumnForTests } = await import('../lib/mail/sends.js')
const { confirmRegistration } = await import('../lib/confirm.js')
const { main } = await import('../lib/cli/index.js')

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(CONFIG)
  await pg.exec('alter table mail_sends drop column subjects')
  _resetSubjectsColumnForTests()
  globalThis.fetch = async () => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => ({ id: 'em_1', data: [{ id: 'em_1' }] }), text: async () => '{}' })
})

const EVENT = { slug: 'summit', title: 'Example Summit', start: '2027-03-06', end: null, city: 'Your City', venue: null, time: null, attendance: 'offline' }

test('a registration confirmation works without the column', async () => {
  const out = await confirmRegistration({ name: 'Rhea', email: 'rhea@example.org', event: EVENT, site: CONFIG.site })
  assert.equal(out.sent, true)
  const again = await confirmRegistration({ name: 'Rhea', email: 'rhea@example.org', event: EVENT, site: CONFIG.site })
  assert.equal(again.skipped, true)
})

test('a plain send and a batch work without the column', async () => {
  const msg = { to: 'bala@example.org', subject: 'Hi', text: 'Hello. https://example.org/unsubscribe' }
  const r = await send(msg, { once: { kind: 'plain', key: 'bala@example.org' }, transactional: true })
  assert.ok(r.id)
  assert.ok(await alreadySent('plain', 'bala@example.org'))
  const b = await sendBatch([{ ...msg, to: 'chitra@example.org', once: { kind: 'plain', key: 'chitra@example.org', covers: ['reg:1'] } }])
  assert.equal(b.sent, 1)
  await recordSend('plain', 'x@example.org', 'id', ['reg:2'])
})

test('certificates --send refuses and says to run setup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'community-subj-'))
  mkdirSync(join(dir, 'templates'))
  const lines = []; const errors = []
  const code = await main(['certificates', '--event', 'summit', '--kind', 'participation', '--send', '--confirm', '1'],
    { cwd: dir, out: (l) => lines.push(l), err: (l) => errors.push(l) })
  assert.notEqual(code, 0)
  assert.match(errors.join('\n'), /run `npm run setup` \(or `community-agent setup`\) first/)
})
