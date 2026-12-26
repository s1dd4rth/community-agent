// `community-agent status`, driven through main() with a scripted io and PGlite.
// What is under test is that no figure appears without its denominator, that
// --json says the same as the text, and that an empty event prints zeros.
import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { main } from '../lib/cli/index.js'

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

const config = (events) => JSON.stringify({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events,
})
const EVENTS = [
  { slug: 'old-meetup', type: 'meetup', title: 'Old Meetup', start: '2020-01-10' },
  { slug: 'summit', type: 'conference', title: 'Example Summit', start: '2999-03-06' },
  { slug: 'hack', type: 'hackathon', title: 'Example Hack', start: '2999-01-02', modules: { judging: false, scanKinds: false, milestones: false } },
  { slug: 'quiet', type: 'meetup', title: 'Quiet Evening', start: '2999-09-01', modules: { checkin: false } },
]

let saved
let dir
beforeEach(async () => {
  saved = process.env.COMMUNITY_CONFIG_JSON
  delete process.env.DATABASE_URL
  process.env.COMMUNITY_CONFIG_JSON = config(EVENTS)
  await pg.exec('delete from proposals; delete from teams; delete from checkins; delete from registrations; delete from mail_sends')
  dir = mkdtempSync(join(tmpdir(), 'community-status-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  if (saved === undefined) delete process.env.COMMUNITY_CONFIG_JSON
  else process.env.COMMUNITY_CONFIG_JSON = saved
})

const io = () => { const lines = []; const errors = []; return { cwd: dir, lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
const reg = async (email, slug, { source = 'site', status = 'confirmed' } = {}) =>
  (await pg.query('insert into registrations (email, name, event_slug, source, status) values ($1, $2, $3, $4, $5) returning id', [email, 'Test Person', slug, source, status])).rows[0].id

async function seed() {
  const a = await reg('a@example.org', 'summit')
  await reg('b@example.org', 'summit')
  await reg('c@example.org', 'summit', { source: 'ticket9' })
  await reg('d@example.org', 'summit', { status: 'pending' })
  await reg('e@example.org', 'other')
  await pg.query('insert into checkins (registration_id, event_slug, desk) values ($1, $2, $3)', [a, 'summit', 'door'])
  await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('summit:reminder', 'a@example.org', 'p1'), ('summit:reminder', 'b@example.org', 'p2'), ('summit:reminder', 'c@example.org', null), ('feedback', 'a@example.org', 'p3'), ('feedback:summit', 'a@example.org', 'p5'), ('feedback:summit', 'b@example.org', 'p6'), ('feedback:other', 'e@example.org', 'p7'), ('feedback:summit:feedback-reminder', 'a@example.org', 'p8'), ('feedback:summitx:feedback-reminder', 'a@example.org', 'p9'), ('other:reminder', 'e@example.org', 'p4'), ('certificate:summit:participation', 'a@example.org', 'c1'), ('certificate:summit:participation', 'b@example.org', 'c2'), ('certificate:summit:volunteer', 'a@example.org', null), ('certificate:summitx:participation', 'a@example.org', 'c3'), ('certificate:other:participation', 'e@example.org', 'c4')")
  await reg('h1@example.org', 'hack')
  await reg('h2@example.org', 'hack')
  const t1 = (await pg.query("insert into teams (event_slug, code, name) values ('hack', 'T1', 'One') returning id")).rows[0].id
  await pg.query("insert into teams (event_slug, code, name) values ('hack', 'T2', 'Two')")
  await pg.query("insert into proposals (event_slug, team_id, version) values ('hack', $1, 1), ('hack', $1, 2)", [t1])
}

test('every count has its denominator', async () => {
  await seed()
  const t = io()
  assert.equal(await main(['status', '--event', 'summit'], t), 0, t.errors.join('\n'))
  const out = t.lines.join('\n')
  assert.match(out, /Registered 3 \(site 2, imported 1\)/)
  assert.match(out, /Checked in 1 of 3/)
  assert.match(out, /Sent 2 of 3 addresses "summit:reminder"/)
  // The feedback invitation is this event's broadcast too, and only this event's.
  assert.match(out, /Sent 2 of 3 addresses "feedback:summit"/)
  assert.match(out, /Sent 1 of 3 addresses "feedback:summit:feedback-reminder"/)
  assert.doesNotMatch(out, /"feedback"|other:reminder|feedback:other|summitx/)
  assert.match(out, /confirmed registrations only/)
  assert.doesNotMatch(out, /Teams/)
  const h = io()
  assert.equal(await main(['status', '--event', 'hack'], h), 0, h.errors.join('\n'))
  assert.match(h.lines.join('\n'), /Teams 2, proposals 1 of 2/)
})

test('passes and addresses are counted apart when an email repeats', async () => {
  await reg('twin@example.org', 'summit')
  await reg('Twin@example.org', 'summit')
  await reg('solo@example.org', 'summit')
  await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ('summit:reminder', 'twin@example.org', 'p1'), ('summit:reminder', 'solo@example.org', 'p2')")
  const t = io()
  assert.equal(await main(['status', '--event', 'summit'], t), 0, t.errors.join('\n'))
  const out = t.lines.join('\n')
  assert.match(out, /Registered 3 \(site 3, imported 0\)/)
  assert.match(out, /Sent 2 of 2 addresses "summit:reminder"/)
  const j = io()
  await main(['status', '--event', 'summit', '--json'], j)
  const e = JSON.parse(j.lines[0]).events[0]
  assert.equal(e.registered.count, 3)
  assert.equal(e.addresses, 2)
})

test('--json matches the text figures', async () => {
  await seed()
  const t = io()
  assert.equal(await main(['status', '--event', 'summit', '--json'], t), 0, t.errors.join('\n'))
  assert.equal(t.lines.length, 1)
  const j = JSON.parse(t.lines[0])
  const e = j.events[0]
  assert.equal(e.slug, 'summit')
  assert.deepEqual(e.registered, { count: 3, site: 2, imported: 1 })
  assert.deepEqual(e.checkedIn, { count: 1, of: 3 })
  assert.deepEqual(e.sent, [{ kind: 'certificate:summit:participation', count: 2, of: 3 }, { kind: 'feedback:summit', count: 2, of: 3 }, { kind: 'feedback:summit:feedback-reminder', count: 1, of: 3 }, { kind: 'summit:reminder', count: 2, of: 3 }])
  const h = io()
  await main(['status', '--event', 'hack', '--json'], h)
  assert.deepEqual(JSON.parse(h.lines[0]).events[0].teams, { teams: 2, proposals: 1, of: 2 })
})

test('an event with nothing yet prints zeros, not blanks', async () => {
  const t = io()
  assert.equal(await main(['status', '--event', 'summit'], t), 0, t.errors.join('\n'))
  const out = t.lines.join('\n')
  assert.match(out, /Registered 0 \(site 0, imported 0\)/)
  assert.match(out, /Checked in 0 of 0/)
  assert.match(out, /Sent 0 of 0/)
  const h = io()
  await main(['status', '--event', 'hack'], h)
  assert.match(h.lines.join('\n'), /Teams 0, proposals 0 of 0/)
  const q = io()
  await main(['status', '--event', 'quiet'], q)
  assert.doesNotMatch(q.lines.join('\n'), /Checked in/)
})

test('no --event lists upcoming first, then past most recent first', async () => {
  const t = io()
  assert.equal(await main(['status', '--json'], t), 0)
  assert.deepEqual(JSON.parse(t.lines[0]).events.map((e) => e.slug), ['hack', 'summit', 'quiet', 'old-meetup'])
})

test('an unknown event or flag is refused', async () => {
  const a = io()
  assert.equal(await main(['status', '--event', 'nope'], a), 1)
  assert.match(a.errors.join('\n'), /No event "nope"/)
  const b = io()
  assert.equal(await main(['status', '--bogus'], b), 2)
})
