// Certificate rules and eligibility: door and talk counts, never minutes.
// A rule is parsed from config, then evaluated over facts the event recorded.
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'
import { upsertAgenda } from '../lib/agenda.js'
import { validate } from '../lib/config.js'
import { listEvents } from '../lib/events.js'
import { report, decide } from '../lib/missed.js'
import { parseRule, evaluate, explain } from '../lib/certificates/rules.js'
import { eligible } from '../lib/certificates/eligible.js'

const EVENT = 'example-conf-27'
const MIN = 60_000
const PATH = 'certificates.kinds.participation.rule'
const sign = { name: 'A Organiser', role: 'Lead organiser' }
const kinds = (rule) => ({
  participation: { rule, title: 'Participation', wording: '{{name}} attended {{event_title}}.', signatories: [sign] },
  volunteer: { title: 'Appreciation', wording: '{{name}} helped.', signatories: [sign] },
  speaker: { title: 'Speaker', wording: '{{name}} spoke.', signatories: [sign] },
})
const cfgWith = (rule, event = {}) => ({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [{ slug: EVENT, type: 'conference', title: 'Example Conf', start: '2027-03-14', certificates: { kinds: kinds(rule) }, ...event }],
})
const eventFor = (rule) => listEvents(cfgWith(rule))[0]
const facts = (door, talks, totalTalks = 3) => ({ door, talks, totalTalks })
const rule = (raw) => parseRule(raw, PATH)

let pg, now
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(cfgWith({ door: true }))
})

// Three talks (t1-t3) one after another today, and a warm-up that does not count.
beforeEach(async () => {
  now = Date.now()
  await pg.exec('delete from talk_scans; delete from missed_scans; delete from session_live; delete from sessions; delete from halls; delete from checkins; delete from registrations; delete from volunteers; delete from speakers')
  const s = (key, from, to, extra = {}) => ({ key, hall_key: 'main', title: key, starts_at: now + from * MIN, ends_at: now + to * MIN, ...extra })
  await upsertAgenda(EVENT, {
    halls: [{ key: 'main', name: 'Main Hall' }],
    sessions: [s('warm', -300, -270, { countable: false }), s('t1', -240, -200), s('t2', -180, -140), s('t3', -120, -80)],
  })
})

let n = 0
async function person(name, { door = false, talks = [], status = 'confirmed' } = {}) {
  const r = (await pg.query(`insert into registrations (email, name, event_slug, status) values ($1, $2, $3, $4) returning id`, [`${name.toLowerCase().replace(/\W+/g, '.')}@example.org`, name, EVENT, status])).rows[0]
  if (door) await pg.query(`insert into checkins (registration_id, event_slug, desk) values ($1, $2, 'door')`, [r.id, EVENT])
  for (const key of talks) {
    const start = { warm: -300, t1: -240, t2: -180, t3: -120 }[key]
    await pg.query(
      `insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via) values ($1, $2, $3, 'main', $4, 'in', $5, 'pass')`,
      [`scan-${String(++n).padStart(6, '0')}`, EVENT, r.id, key, new Date(now + (start + 2) * MIN)])
  }
  return r.id
}

test('door OR 3 talks passes a person with no door check-in and 3 talks, and fails one with 2', () => {
  const r = rule({ anyOf: [{ door: true }, { talks: 3 }] })
  assert.equal(evaluate(r, facts(false, 3)), true)
  assert.equal(evaluate(r, facts(false, 2)), false)
  assert.equal(evaluate(r, facts(true, 0)), true)
})

test('allOf needs every part', () => {
  const r = rule({ allOf: [{ door: true }, { talks: 2 }] })
  assert.equal(evaluate(r, facts(true, 2)), true)
  assert.equal(evaluate(r, facts(true, 1)), false)
  assert.equal(evaluate(r, facts(false, 2)), false)
})

test('talks of all on a two-talk agenda needs both', () => {
  const r = rule({ talks: 1, of: 'all' })
  assert.equal(evaluate(r, facts(true, 1, 2)), false)
  assert.equal(evaluate(r, facts(false, 2, 2)), true)
  assert.equal(evaluate(r, facts(false, 0, 0)), false, 'an agenda with no talks has no one who attended every talk')
})

test('minutes is rejected with the reason', () => {
  const why = 'rules count talks, not minutes (a day that runs late makes a minutes rule unfair)'
  assert.throws(() => rule({ minutes: 90 }), new Error(`${PATH}: ${why}`))
  assert.throws(() => rule({ anyOf: [{ door: true }, { minutes: 90 }] }), new Error(`${PATH}.anyOf[1]: ${why}`))
  assert.throws(() => validate(cfgWith({ minutes: 90 })), /events\[0\]\.certificates\.kinds\.participation\.rule: rules count talks, not minutes/)
})

test('a bad rule names its path', () => {
  assert.throws(() => rule({ talks: 0 }), /certificates\.kinds\.participation\.rule\.talks: expected a whole number/)
  assert.throws(() => rule({ talks: 2, of: 'some' }), /\.of: expected "all"/)
  assert.throws(() => rule({ door: true, talks: 2 }), /expected exactly one of/)
  assert.throws(() => rule({ anyOf: [] }), /\.anyOf: expected a non-empty array/)
  assert.throws(() => rule({ attended: true }), /unknown rule key "attended"/)
  assert.throws(() => rule('door'), /expected a rule like/)
})

test('config validation names the feature when a rule needs one that is off', () => {
  assert.throws(
    () => validate(cfgWith({ door: true }, { modules: { checkin: false } })),
    /events\[0\]\.certificates\.kinds\.participation\.rule\.door: a door rule needs the checkin feature, which is off/)
  assert.throws(
    () => validate(cfgWith({ anyOf: [{ door: true }, { talks: 3 }] }, { modules: { talkCheckin: false, ratings: false, missedScans: false } })),
    /rule\.anyOf\[1\]\.talks: a talks rule needs the talkCheckin feature, which is off/)
  assert.doesNotThrow(() => validate(cfgWith({ door: true })))
})

test('volunteer and speaker certificates take no rule', () => {
  const c = cfgWith({ door: true })
  c.events[0].certificates.kinds.volunteer.rule = { door: true }
  assert.throws(() => validate(c), /certificates\.kinds\.volunteer\.rule: a volunteer certificate takes no rule/)
})

test('eligible reports considered and reasons for the dry run', async () => {
  const ev = eventFor({ anyOf: [{ door: true }, { talks: 3 }] })
  await person('Door Dev', { door: true })
  await person('Three Tae', { talks: ['t1', 't2', 't3'] })
  await person('Two Tay', { talks: ['t1', 't2'] })
  await person('Nobody Nan')
  await person('Pending Pia', { door: true, status: 'pending' })
  const out = await eligible(EVENT, 'participation', { event: ev })
  assert.equal(out.considered, 4, 'confirmed registrations only')
  assert.deepEqual(out.people.map((p) => p.name).sort(), ['Door Dev', 'Three Tae'])
  assert.deepEqual(out.reasons, { 'no door check-in or talks': 1, '2 of 3 talks': 1 })
  const tae = out.people.find((p) => p.name === 'Three Tae')
  assert.match(tae.subject, /^reg:\d+$/)
  assert.deepEqual(tae.facts, { door: false, talks: 3, totalTalks: 3 })
})

test('a warm-up session is not a talk', async () => {
  const ev = eventFor({ talks: 3 })
  await person('Warm Wen', { talks: ['warm', 't1', 't2'] })
  const out = await eligible(EVENT, 'participation', { event: ev })
  assert.equal(out.people.length, 0)
  assert.deepEqual(out.reasons, { '2 of 3 talks': 1 })
})

test('of all counts every countable talk, warm-ups excluded', async () => {
  const ev = eventFor({ talks: 1, of: 'all' })
  await person('Every Eve', { talks: ['t1', 't2', 't3'] })
  await person('Most Max', { talks: ['t1', 't2'] })
  const out = await eligible(EVENT, 'participation', { event: ev })
  assert.deepEqual(out.people.map((p) => p.name), ['Every Eve'])
  assert.deepEqual(out.reasons, { '2 of 3 talks': 1 })
})

test('an accepted missed report makes a person eligible; a declined one does not', async () => {
  const ev = eventFor({ talks: 3 })
  const accepted = await person('Accepted Ana', { talks: ['t1', 't2'] })
  const declined = await person('Declined Dan', { talks: ['t1', 't2'] })
  await report({ id: accepted, event_slug: EVENT }, [{ id: 'report-aaaa0001', session: 't3', action: 'in' }], { now })
  await report({ id: declined, event_slug: EVENT }, [{ id: 'report-aaaa0002', session: 't3', action: 'in' }], { now })

  let out = await eligible(EVENT, 'participation', { event: ev })
  assert.equal(out.people.length, 0, 'a report alone is not attendance')

  await decide('report-aaaa0001', 'accepted', 'cli', { eventSlug: EVENT, now })
  await decide('report-aaaa0002', 'declined', 'cli', { eventSlug: EVENT, now })
  out = await eligible(EVENT, 'participation', { event: ev })
  assert.deepEqual(out.people.map((p) => p.name), ['Accepted Ana'])
  assert.deepEqual(out.reasons, { '2 of 3 talks': 1 })
})

test('talks are counted by the stored session key, not re-resolved from hall and time', async () => {
  const ev = eventFor({ talks: 1, of: 'all' })
  // Both scans fall inside t1's slot but are stored against the warm-up, which is not a talk.
  const id = await person('Stored Sam')
  await pg.query(
    `insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via) values ('scan-stored1', $1, $2, 'main', 'warm', 'in', $3, 'pass')`,
    [EVENT, id, new Date(now - 235 * MIN)])
  // And a t1 scan stored at a time inside t2's slot still counts as t1.
  const other = await person('Moved Mo')
  await pg.query(
    `insert into talk_scans (id, event_slug, registration_id, hall_key, session_key, action, scanned_at, via) values ('scan-stored2', $1, $2, 'main', 't1', 'in', $3, 'pass')`,
    [EVENT, other, new Date(now - 175 * MIN)])
  const out = await eligible(EVENT, 'participation', { event: ev })
  assert.equal(out.people.length, 0)
  assert.deepEqual(out.reasons, { '0 of 3 talks': 1, '1 of 3 talks': 1 })
})

test('the reason names only what the rule asked for', () => {
  const none = facts(false, 0)
  assert.equal(explain(rule({ talks: 3 }), none), '0 of 3 talks')
  assert.equal(explain(rule({ door: true }), none), 'no door check-in')
  assert.equal(explain(rule({ anyOf: [{ door: true }, { talks: 3 }] }), none), 'no door check-in or talks')
  assert.equal(explain(rule({ talks: 1, of: 'all' }), none), '0 of 3 talks')
  assert.equal(explain(rule({ door: true }), facts(false, 2)), 'no door check-in')
})

test('a door check-in with no talks under allOf [door, talks 2] reads 0 of 2 talks', () => {
  assert.equal(explain(rule({ allOf: [{ door: true }, { talks: 2 }] }), facts(true, 0)), '0 of 2 talks')
})

test('volunteers and speakers: every confirmed one, nobody withdrawn', async () => {
  const ev = eventFor({ door: true })
  await pg.query(`insert into volunteers (event_slug, key, name, email, role, source, status) values ($1, 'v-one', 'Vee One', 'vee@example.org', 'Desk', 'csv', 'confirmed'), ($1, 'v-two', 'Vee Two', 'vee2@example.org', 'Desk', 'csv', 'withdrawn')`, [EVENT])
  await pg.query(`insert into speakers (event_slug, key, name, email, source, status) values ($1, 'sam-speaker', 'Sam Speaker', null, 'config', 'confirmed'), ($1, 'old-speaker', 'Old Speaker', null, 'config', 'withdrawn')`, [EVENT])
  const vols = await eligible(EVENT, 'volunteer', { event: ev })
  assert.deepEqual(vols.people.map((p) => [p.subject.replace(/\d+$/, 'N'), p.name]), [['vol:N', 'Vee One']])
  assert.equal(vols.considered, 1)
  const spk = await eligible(EVENT, 'speaker', { event: ev })
  assert.deepEqual(spk.people.map((p) => [p.subject, p.name, p.email]), [['spk:sam-speaker', 'Sam Speaker', null]])
  await assert.rejects(() => eligible(EVENT, 'winner', { event: ev }), /Unknown certificate kind/)
})
