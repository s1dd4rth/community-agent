// Volunteers and speakers on file, and emailable through the guarded send:
// the segments, the placeholders they fill, `people import`, and the three templates.
import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { listEvents } from '../lib/events.js'
import { syncAgendas } from '../lib/agenda.js'
import { segment } from '../lib/segments.js'
import { linkFor } from '../lib/crew.js'
import { main } from '../lib/cli/index.js'

const SLUG = 'example-conf-27'
const cfg = {
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console', replyTo: 'hello@example.org' },
  events: [
    {
      slug: SLUG, type: 'conference', title: 'Example Conf', start: '2027-03-13',
      agenda: {
        halls: [{ key: 'main', name: 'Main Hall' }, { key: 'lab', name: 'Lab Room' }],
        speakers: [
          { key: 'asha', name: 'Asha Rao', email: 'asha@example.org' },
          { key: 'bala', name: 'Bala K', email: 'bala@example.org' },
          { key: 'chitra', name: 'Chitra Nair' },
          { key: 'devi', name: 'Devi Iyer', email: 'devi@example.org' },
        ],
        sessions: [
          { key: 'opening', hall: 'main', start: '09:30', end: '10:00', title: 'Opening Talk', speakers: ['asha'] },
          { key: 'workshop', hall: 'lab', start: '11:00', end: '12:30', title: 'Hands-on Workshop', kind: 'workshop', speakers: ['asha', 'bala'] },
          { key: 'panel', hall: 'main', start: '14:00', end: '14:45', title: 'Panel', speakers: ['chitra'] },
        ],
      },
    },
  ],
}

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(cfg)
  await ensureMailModel()
})

const saved = {}
const ENV = ['COMMUNITY_CONFIG_JSON', 'BADGE_SECRET', 'MAIL_PROVIDER', 'DATABASE_URL']
let dir
let realLog
beforeEach(async () => {
  for (const k of ENV) saved[k] = process.env[k]
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg)
  process.env.BADGE_SECRET = 'a-test-secret-of-enough-length'
  delete process.env.MAIL_PROVIDER
  delete process.env.DATABASE_URL
  await pg.exec('delete from volunteers; delete from crew_links; delete from session_speakers; delete from speakers; delete from sessions; delete from halls; delete from mail_sends')
  await syncAgendas(listEvents(cfg))
  dir = mkdtempSync(join(tmpdir(), 'community-people-'))
  mkdirSync(join(dir, 'templates'))
  realLog = console.log
  console.log = () => {}
})
afterEach(() => {
  console.log = realLog
  rmSync(dir, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const io = () => { const lines = []; const errors = []; return { cwd: dir, lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
const csv = (text) => { const p = join(dir, 'people.csv'); writeFileSync(p, text); return p }
const importArgs = (file, ...extra) => ['people', 'import', '--event', SLUG, '--kind', 'volunteer', '--file', file, ...extra]
const sendArgs = (template, to, ...extra) => ['send', '--event', SLUG, '--template', template, '--to', to, ...extra]
const preview = (template) => readFileSync(join(dir, '.data', 'previews', `${SLUG}-${template}.txt`), 'utf8')

test('speakers segment leaves out a speaker with no confirmed session', async () => {
  // Devi has an email and no session; Chitra has a session and no email.
  const rows = await segment(SLUG, 'speakers')
  assert.deepEqual(rows.map((r) => r.email), ['asha@example.org', 'bala@example.org'])
  assert.deepEqual(rows[0].registrationIds, [])
  // A withdrawn session no longer counts as a session.
  await pg.query("update sessions set status = 'withdrawn' where key = 'workshop'")
  assert.deepEqual((await segment(SLUG, 'speakers')).map((r) => r.email), ['asha@example.org'])
})

test('a speaker on two sessions gets both lines', async () => {
  writeFileSync(join(dir, 'templates', 'talks.txt'),
    'subject: Your talks\n\nHi {{first_name}},\n\n{{session_title}}\n--\n{{session_time}}\n--\n{{hall_name}}\n\n{{unsubscribe_url}}\n')
  const t = io()
  assert.equal(await main(sendArgs('talks', 'speakers'), t), 0, t.errors.join('\n'))
  const body = preview('talks')
  assert.match(body, /^To: asha@example\.org$/m)
  assert.match(body, /Opening Talk\nHands-on Workshop\n--\n/)
  assert.match(body, /Saturday 13 March, 09:30–10:00\nSaturday 13 March, 11:00–12:30\n--\n/)
  assert.match(body, /Main Hall\nLab Room\n\n/)
})

test('the dry run for speakers prints N of M speakers with an email', async () => {
  writeFileSync(join(dir, 'templates', 'talks.txt'), 'subject: Your talk\n\nHi {{first_name}}, {{session_title}}\n\n{{unsubscribe_url}}\n')
  const t = io()
  assert.equal(await main(sendArgs('talks', 'speakers'), t), 0, t.errors.join('\n'))
  assert.ok(t.lines.includes('2 addresses of 3 speakers on a confirmed session (1 with no email).'), t.lines.join('\n'))
})

test('--to speakers is refused when the speakers feature is off', async () => {
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({ ...cfg, events: [{ ...cfg.events[0], modules: { speakers: false } }] })
  writeFileSync(join(dir, 'templates', 'talks.txt'), 'subject: Your talk\n\nHi {{first_name}}\n\n{{unsubscribe_url}}\n')
  const t = io()
  assert.equal(await main(sendArgs('talks', 'speakers'), t), 1)
  assert.match(t.errors.join('\n'), /speakers is off for this event/)
})

test('pass_url in a volunteers template is refused in the dry run, naming it', async () => {
  writeFileSync(join(dir, 'templates', 'bad.txt'), 'subject: Hello\n\nYour pass {{pass_url}} and {{crew_url}}\n\n{{unsubscribe_url}}\n')
  await main(importArgs(csv('name,email,role,hall\nVera Menon,vera@example.org,usher,\n'), '--commit'), io())
  const t = io()
  assert.equal(await main(sendArgs('bad', 'volunteers'), t), 1)
  const said = t.errors.join('\n')
  assert.match(said, /\{\{pass_url\}\}/)
  assert.doesNotMatch(said, /\{\{crew_url\}\}/)
  assert.match(said, /volunteers/)
})

test('session and crew placeholders are refused for the registration segments', async () => {
  writeFileSync(join(dir, 'templates', 'bad.txt'), 'subject: Hello\n\n{{session_title}} {{hall_name}} {{session_time}} {{crew_url}}\n')
  const t = io()
  assert.equal(await main(sendArgs('bad', 'registered'), t), 1)
  for (const p of ['session_title', 'hall_name', 'session_time', 'crew_url']) assert.match(t.errors.join('\n'), new RegExp(`\\{\\{${p}\\}\\}`))
})

test('speakers cannot fill pass_url or crew_url', async () => {
  writeFileSync(join(dir, 'templates', 'bad.txt'), 'subject: Hello\n\n{{pass_url}} {{crew_url}}\n')
  const t = io()
  assert.equal(await main(sendArgs('bad', 'speakers'), t), 1)
  assert.match(t.errors.join('\n'), /\{\{pass_url\}\}.*\{\{crew_url\}\}|\{\{crew_url\}\}.*\{\{pass_url\}\}/)
})

test('people import dry run writes nothing; commit stores volunteers and skips bad rows by number', async () => {
  const file = csv([
    'name,email,role,hall',
    'Vera Menon,vera@example.org,usher,main',
    'Wilson Das,wilson@gmial.com,usher,',
    'Xena Paul,xena@example.org,,lab',
    'Yash Kumar,yash@example.org,registration,nowhere',
    'Vera Again,VERA@example.org,usher,',
  ].join('\n'))
  const dry = io()
  assert.equal(await main(importArgs(file), dry), 0, dry.errors.join('\n'))
  const said = dry.lines.join('\n')
  assert.match(said, /row 2:.*gmial\.com/)
  assert.match(said, /row 4:.*nowhere/)
  assert.match(said, /row 5:.*already on row 1/)
  assert.match(said, /volunteers: would add 2, update 0/)
  assert.match(said, /would mint 2 crew links/)
  assert.equal((await pg.query('select count(*)::int as n from volunteers')).rows[0].n, 0)
  assert.equal((await pg.query('select count(*)::int as n from crew_links')).rows[0].n, 0)

  const live = io()
  assert.equal(await main(importArgs(file, '--commit'), live), 0, live.errors.join('\n'))
  const rows = (await pg.query('select name, email, role, source, status, crew_link_id from volunteers order by id')).rows
  assert.deepEqual(rows.map((r) => [r.email, r.role, r.source, r.status]), [
    ['vera@example.org', 'usher', 'csv', 'confirmed'],
    ['xena@example.org', 'volunteer', 'csv', 'confirmed'],
  ])
  assert.ok(rows.every((r) => r.crew_link_id))
  const links = (await pg.query('select id, role, scope, label from crew_links order by label')).rows
  assert.deepEqual(links.map((l) => [l.role, l.scope, l.label]), [['hall', 'main', 'Vera Menon'], ['hall', 'lab', 'Xena Paul']])

  // Run again: nothing new, no second link.
  const again = io()
  assert.equal(await main(importArgs(file, '--commit'), again), 0)
  assert.equal((await pg.query('select count(*)::int as n from crew_links')).rows[0].n, 2)
  assert.equal((await pg.query('select count(*)::int as n from volunteers')).rows[0].n, 2)
})

test('volunteer import mints a crew link for a hall volunteer and the welcome shows it', async () => {
  const file = csv('name,email,role,hall\nVera Menon,vera@example.org,usher,main\nWilson Das,wilson@example.org,registration,\n')
  assert.equal(await main(importArgs(file, '--commit'), io()), 0)
  const link = (await pg.query('select crew_link_id from volunteers where email = $1', ['vera@example.org'])).rows[0].crew_link_id
  assert.ok(link)
  assert.equal((await pg.query('select crew_link_id from volunteers where email = $1', ['wilson@example.org'])).rows[0].crew_link_id, null)

  const rows = await segment(SLUG, 'volunteers')
  assert.deepEqual(rows.map((r) => r.email), ['vera@example.org', 'wilson@example.org'])

  // The shipped template, read from the package.
  const t = io()
  assert.equal(await main(sendArgs('volunteer-welcome', 'volunteers'), t), 0, t.errors.join('\n'))
  assert.ok(t.lines.some((l) => /^2 of 2 volunteers on file \(0 withdrawn, not sent\)\.$/.test(l)), t.lines.join('\n'))
  const body = preview('volunteer-welcome')
  const url = body.match(/https:\/\/example\.org\/crew\?t=([0-9a-f]{12}\.[0-9a-f]+)/)
  assert.ok(url, body)
  assert.equal((await linkFor(url[1])).scope, 'main')
  assert.match(body, /^To: vera@example\.org$/m)

  // A revoked link renders as nothing.
  await pg.query('update crew_links set revoked_at = now() where id = $1', [link])
  assert.equal((await segment(SLUG, 'volunteers'))[0].crewLinkId ?? null, null)
})

test('the speaker templates ship and render for a speaker', async () => {
  for (const name of ['speaker-welcome', 'speaker-guide']) {
    const t = io()
    assert.equal(await main(sendArgs(name, 'speakers'), t), 0, `${name}: ${t.errors.join('\n')}`)
    const body = preview(name)
    assert.match(body, /^Subject: .+$/m)
    assert.match(body, /Opening Talk/)
    assert.doesNotMatch(body, /\{\{|\}\}/)
  }
})

test('people import refuses a kind it does not know and an event without crew', async () => {
  const file = csv('name,email,role,hall\nVera,vera@example.org,usher,\n')
  const a = io()
  assert.equal(await main(['people', 'import', '--event', SLUG, '--kind', 'speaker', '--file', file], a), 2)
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({ ...cfg, events: [{ ...cfg.events[0], modules: { crew: false } }] })
  const b = io()
  assert.equal(await main(importArgs(file), b), 1)
  assert.match(b.errors.join('\n'), /crew feature is off/)
})

const link = async (email) => (await pg.query('select crew_link_id from volunteers where email = $1', [email])).rows[0].crew_link_id

test('a volunteer who moves hall gets a new link and the old one stays live', async () => {
  await main(importArgs(csv('name,email,role,hall\nVera Menon,vera@example.org,usher,main\n'), '--commit'), io())
  const old = await link('vera@example.org')
  const moved = csv('name,email,role,hall\nVera Menon,vera@example.org,usher,lab\n')
  const dry = io()
  assert.equal(await main(importArgs(moved), dry), 0, dry.errors.join('\n'))
  const said = dry.lines.join('\n')
  assert.match(said, /would mint 1 crew links \(1 for moved volunteers\)/)
  assert.ok(said.includes(`Vera Menon: hall main → lab. New link minted; the old link ${old} still works until you run \`community-agent crew revoke ${old}\`.`), said)
  assert.doesNotMatch(said, /@/)
  assert.equal(await link('vera@example.org'), old, 'dry run changes nothing')

  const live = io()
  assert.equal(await main(importArgs(moved, '--commit'), live), 0)
  assert.match(live.lines.join('\n'), /minted 1 crew links \(1 for moved volunteers\)/)
  const fresh = await link('vera@example.org')
  assert.notEqual(fresh, old)
  const links = (await pg.query('select id, scope, revoked_at from crew_links order by created_at, id')).rows
  assert.equal(links.length, 2)
  assert.ok(links.every((l) => l.revoked_at === null))
  assert.equal(links.find((l) => l.id === fresh).scope, 'lab')
})

test('a link an organiser revoked is not re-minted on re-import', async () => {
  const file = csv('name,email,role,hall\nVera Menon,vera@example.org,usher,main\n')
  await main(importArgs(file, '--commit'), io())
  const id = await link('vera@example.org')
  await pg.query('update crew_links set revoked_at = now() where id = $1', [id])
  const t = io()
  assert.equal(await main(importArgs(file, '--commit'), t), 0)
  assert.match(t.lines.join('\n'), /Vera Menon: link revoked by an organiser; not re-issued/)
  assert.equal(await link('vera@example.org'), id)
  assert.equal((await pg.query('select count(*)::int as n from crew_links')).rows[0].n, 1)
})

test('a blank hall changes nothing about a volunteer\'s link', async () => {
  await main(importArgs(csv('name,email,role,hall\nVera Menon,vera@example.org,usher,main\n'), '--commit'), io())
  const id = await link('vera@example.org')
  await main(importArgs(csv('name,email,role,hall\nVera Menon,vera@example.org,usher,\n'), '--commit'), io())
  assert.equal(await link('vera@example.org'), id)
  assert.equal((await pg.query('select count(*)::int as n from crew_links where revoked_at is null')).rows[0].n, 1)
})

test('a withdrawn volunteer is not in the segment, and a re-import says it would re-confirm them', async () => {
  const file = csv('name,email,role,hall\nVera Menon,vera@example.org,usher,\nWilson Das,wilson@example.org,usher,\n')
  await main(importArgs(file, '--commit'), io())
  await pg.query("update volunteers set status = 'withdrawn' where email = 'wilson@example.org'")
  assert.deepEqual((await segment(SLUG, 'volunteers')).map((r) => r.email), ['vera@example.org'])

  writeFileSync(join(dir, 'templates', 'v.txt'), 'subject: Hi\n\nHi {{first_name}}\n\n{{unsubscribe_url}}\n')
  const send = io()
  assert.equal(await main(sendArgs('v', 'volunteers'), send), 0, send.errors.join('\n'))
  assert.ok(send.lines.includes('1 of 2 volunteers on file (1 withdrawn, not sent).'), send.lines.join('\n'))

  const dry = io()
  await main(importArgs(file), dry)
  assert.match(dry.lines.join('\n'), /1 withdrawn volunteer would be re-confirmed/)
  await main(importArgs(file, '--commit'), io())
  assert.equal((await segment(SLUG, 'volunteers')).length, 2)
})

test('the dry run says how many already had this template', async () => {
  await main(importArgs(csv('name,email,role,hall\nVera Menon,vera@example.org,usher,\n'), '--commit'), io())
  await pg.query("insert into mail_sends (kind, recipient_key) values ($1, 'vera@example.org')", [`${SLUG}:volunteer-welcome`])
  const t = io()
  assert.equal(await main(sendArgs('volunteer-welcome', 'volunteers'), t), 0, t.errors.join('\n'))
  assert.ok(t.lines.includes('1 already sent this template.'), t.lines.join('\n'))
})
