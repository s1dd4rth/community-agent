// `community-agent report`: the post-event report. What is under test is that
// every figure carries its denominator (or says why it has none), that a
// feature that is off reads "Not collected", that nothing identifying leaks,
// and that the Markdown and the JSON say the same thing. The demo's conference
// is the fixture: it has an agenda, door check-ins, talk scans, ratings and
// missed-scan reports, all invented.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

process.env.DEMO_MODE = '1'
const { startDemo, applyDemoEnv } = await import('../lib/demo.js')
applyDemoEnv()
const { _setDbForTests } = await import('../lib/db.js')
const { ensureForConfig } = await import('../lib/schema.js')
const { loadConfig } = await import('../lib/config.js')
const { getEvent } = await import('../lib/events.js')
const { buildReport, toMarkdown } = await import('../lib/report.js')
const { feedbackKinds, summary: feedbackSummary } = await import('../lib/feedback.js')
const { summary } = await import('../lib/ratings.js')
const { main } = await import('../lib/cli/index.js')
const { USAGE } = await import('../lib/cli/report.js')

let demo
let slug
before(async () => {
  demo = await startDemo()
  slug = demo.credentials.conference.event
})

const section = (report, id) => report.sections.find((s) => s.id === id)
const ORDER = ['registration', 'arrival', 'talks', 'ratings', 'missed', 'feedback', 'certificates', 'mail', 'hackathon']

test('a report before the event has every section and no throw', async () => {
  const config = await loadConfig()
  const pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  try {
    await ensureForConfig(config)
    const report = await buildReport(slug)
    assert.deepEqual(report.sections.map((s) => s.id), ORDER)
    for (const s of report.sections) assert.ok(s.source, `${s.id} names its source`)
    const reg = section(report, 'registration')
    assert.equal(reg.rows.find((r) => r.label === 'Confirmed registrations').value, 0)
    const md = toMarkdown(report)
    assert.match(md, /Door check-ins/)
    for (const sec of report.sections) for (const r of sec.rows) assert.ok(!/could not be worked out/.test(r.note || ''), `${sec.id}: ${r.label}`)
  } finally {
    _setDbForTests(demo.sql)
  }
})

test('a feature that is off reads Not collected', async () => {
  const event = { ...getEvent(await loadConfig(), slug) }
  event.modules = { ...event.modules, ratings: false, missedScans: false, feedback: false, certificates: false }
  const report = await buildReport(slug, { event })
  for (const id of ['ratings', 'missed', 'feedback', 'certificates']) {
    const s = section(report, id)
    assert.deepEqual(s.rows, [], id)
    assert.match(s.note, /^Not collected \(\w+ was off\)$/, id)
  }
  assert.match(toMarkdown(report), /Not collected \(ratings was off\)/)
  assert.match(section(report, 'hackathon').note, /Not collected \(teams was off\)/)
  // The others stay on.
  assert.ok(section(report, 'talks').rows.length > 0)
})

test('every row has a denominator or a note', async () => {
  const report = await buildReport(slug)
  let rows = 0
  for (const s of report.sections) {
    for (const r of s.rows) {
      rows += 1
      assert.ok('of' in r && 'value' in r && r.label, `${s.id}: ${JSON.stringify(r)} has label, value and of`)
      if (r.of === null) assert.ok(r.note, `${s.id}: "${r.label}" has no denominator and no note`)
      else assert.equal(typeof r.of, 'number', `${s.id}: "${r.label}" of is a number`)
      if (typeof r.value === 'number' && typeof r.of === 'number') assert.ok(r.value <= r.of, `${s.id}: "${r.label}" ${r.value} of ${r.of}`)
    }
  }
  assert.ok(rows > 30, `the demo conference fills the report (${rows} rows)`)
  // The demo has door check-ins, talk scans and ratings, so these are not empty.
  assert.ok(section(report, 'arrival').rows.find((r) => r.label === 'Door check-ins').value > 0)
  assert.ok(section(report, 'ratings').rows.some((r) => /ratings$/.test(r.label) && r.value > 0))
  // Typos at sign-up are recorded nowhere, and the row says so.
  const typos = section(report, 'registration').rows.find((r) => /typos/.test(r.label))
  assert.equal(typos.of, null)
  assert.match(typos.note, /not recorded/)
  // Certificates: people of registered, addresses of those who qualify.
  const certs = section(report, 'certificates').rows
  const qualify = certs.find((r) => r.label === 'Participation: people who qualify')
  assert.equal(qualify.of, section(report, 'registration').rows.find((r) => r.label === 'Confirmed registrations').value)
  assert.equal(certs.find((r) => r.label === 'Participation: addresses sent').of, qualify.value)
})

test('no email address or name from the seed appears in the Markdown', async () => {
  const report = await buildReport(slug)
  const md = toMarkdown(report) + JSON.stringify(report)
  const people = [
    ...(await demo.sql`select name, email from registrations`),
    ...(await demo.sql`select name, email from volunteers`),
    ...(await demo.sql`select name, email from speakers where email is not null`),
  ]
  assert.ok(people.length > 40)
  for (const p of people) {
    assert.ok(!md.includes(p.email), `an address leaked: ${p.email}`)
    assert.ok(!md.toLowerCase().includes(p.name.toLowerCase()), `a name leaked: ${p.name}`)
  }
  assert.ok(!/@/.test(md), 'no address of any kind')
  // Comments are counted, not quoted.
  const comments = await demo.sql`select comment from talk_ratings where event_slug = ${slug} and comment is not null`
  assert.ok(comments.length > 0)
  for (const c of comments) assert.ok(!md.includes(c.comment), 'a rating comment was quoted')
  const counted = section(report, 'ratings').rows.find((r) => r.label === 'Ratings with a comment')
  assert.equal(counted.value, comments.length)
})

test("talks section matches the ratings summary's checked_in", async () => {
  const report = await buildReport(slug)
  const rows = await summary(slug)
  assert.ok(rows.length >= 4)
  const talks = section(report, 'talks').rows
  const ratings = section(report, 'ratings').rows
  for (const r of rows) {
    const t = talks.find((x) => x.label === `${r.title}: checked in`)
    assert.ok(t, `a talks row for ${r.title}`)
    assert.equal(t.value, r.checked_in, r.session_key)
    const rt = ratings.find((x) => x.label === `${r.title}: ratings`)
    assert.equal(rt.value, r.ratings)
    assert.equal(rt.of, r.checked_in)
    const out = talks.find((x) => x.label === `${r.title}: checked out`)
    assert.equal(out.of, r.checked_in)
  }
})

test('--json and Markdown agree', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'community-report-'))
  const saved = process.env.DATABASE_URL
  delete process.env.DATABASE_URL
  const io = () => { const lines = []; const errors = []; return { cwd: process.cwd(), lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
  try {
    const j = io()
    assert.equal(await main(['report', '--event', slug, '--json'], j), 0, j.errors.join('\n'))
    const parsed = JSON.parse(j.lines.join('\n'))
    const m = io()
    assert.equal(await main(['report', '--event', slug], m), 0, m.errors.join('\n'))
    const md = m.lines.join('\n')
    assert.equal(md, toMarkdown(await buildReport(slug)).trimEnd())
    assert.deepEqual(parsed.sections.map((s) => s.id), ORDER)
    for (const s of parsed.sections) {
      assert.ok(md.includes(`## ${s.title}`))
      for (const r of s.rows) {
        const line = md.split('\n').find((l) => l.startsWith(`- ${r.label}: `))
        assert.ok(line, `Markdown has "${r.label}"`)
        assert.ok(line.includes(String(r.value ?? (r.of === null ? 'not recorded' : 'none'))), `${r.label} value`)
        if (r.of === null) assert.ok(line.includes(`(no denominator: ${r.note})`), `${r.label} no-denominator wording`)
        else assert.ok(line.includes(` of ${r.of}`), `${r.label} of`)
      }
    }
    // --out writes the file and prints nothing else.
    const o = io()
    assert.equal(await main(['report', '--event', slug, '--out', join(dir, 'report.md')], o), 0, o.errors.join('\n'))
    assert.equal(readFileSync(join(dir, 'report.md'), 'utf8'), md + '\n')
    // A bad invocation is a usage error.
    const bad = io()
    assert.equal(await main(['report'], bad), 2)
    assert.match(bad.errors.join('\n'), /--event is required/)
    const unknown = io()
    assert.equal(await main(['report', '--event', 'nope'], unknown), 1)
    assert.match(unknown.errors.join('\n'), /No event "nope"/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    if (saved !== undefined) process.env.DATABASE_URL = saved
  }
})

test('USAGE lists every flag and --help is wired', async () => {
  for (const f of ['--event', '--out', '--json']) assert.ok(USAGE.includes(f), f)
  const lines = []
  assert.equal(await main(['report', '--help'], { cwd: '.', out: (l) => lines.push(l), err: () => {} }), 0)
  assert.ok(lines.join('\n').includes(USAGE))
})

test('certificate and mail figures keep their units', async () => {
  const { sql } = demo
  const qualifying = (await sql`select lower(r.email) as e from registrations r join checkins c on c.registration_id = r.id where r.event_slug = ${slug} order by r.id limit 3`).map((r) => r.e)
  const stranger = (await sql`select lower(email) as e from registrations where event_slug = ${slug} and id not in (select registration_id from checkins) limit 1`)[0].e
  const kind = `certificate:${slug}:participation`
  try {
    await sql`insert into mail_sends (kind, recipient_key, provider_id) values (${kind}, ${qualifying[0]}, 'p1'), (${kind}, ${qualifying[1]}, 'p2'), (${kind}, ${qualifying[2]}, null), (${kind}, ${stranger}, 'p3'), (${`${slug}:reminder`}, ${qualifying[0]}, 'p4')`
    await sql`insert into mail_optouts (email) values (${qualifying[1]})`
    const report = await buildReport(slug)
    const certs = section(report, 'certificates').rows
    const sent = certs.find((r) => r.label === 'Participation: addresses sent')
    assert.equal(sent.value, 2, 'a failed send and an address that does not qualify are not counted')
    assert.equal(sent.of, certs.find((r) => r.label === 'Participation: people who qualify').value)
    assert.match(sent.note, /font/)
    const mail = section(report, 'mail').rows
    const ledger = mail.find((r) => r.label === `Sent: ${kind}`)
    assert.equal(ledger.value, 3)
    assert.equal(ledger.of, 4)
    const addressed = mail.find((r) => r.label === 'Addressed (any event mail)')
    assert.equal(addressed.value, 3)
    assert.equal(addressed.of, null)
    assert.match(addressed.note, /opt-out/)
    const out = mail.find((r) => r.label === 'Opted out of those addressed')
    assert.deepEqual([out.value, out.of], [1, 3])
    assert.ok(!/: none \(no denominator/.test(toMarkdown(report)), 'an unrecorded figure does not read as zero')
    assert.match(toMarkdown(report), /Email typos caught at sign-up: not recorded \(no denominator/)
  } finally {
    await sql`delete from mail_sends`
    await sql`delete from mail_optouts`
  }
})

test('feedback figures stay within their denominators', async () => {
  const { sql } = demo
  const fk = feedbackKinds(slug)
  const regs = await sql`select r.id, lower(r.email) as e, (c.id is not null) as door from registrations r left join checkins c on c.registration_id = r.id where r.event_slug = ${slug} order by r.id`
  const [a, b, unmailed] = regs.filter((r) => r.door)
  const walkIn = regs.find((r) => !r.door) // answered, never checked in
  try {
    await sql`insert into mail_sends (kind, recipient_key, provider_id) values (${fk.exact}, ${a.e}, 'f1'), (${fk.exact}, ${b.e}, 'f2'), (${fk.exact}, ${walkIn.e}, 'f3')`
    for (const r of [a, walkIn, unmailed]) await sql`insert into feedback (event_slug, subject_key) values (${slug}, ${`reg:${r.id}`})`
    const report = await buildReport(slug)
    const rows = section(report, 'feedback').rows
    const door = section(report, 'arrival').rows.find((r) => r.label === 'Door check-ins').value
    const passes = rows.find((r) => r.label === 'Responses from checked-in passes')
    assert.deepEqual([passes.value, passes.of], [2, door], 'the walk-in is not counted against the door')
    const addrs = rows.find((r) => r.label === 'Responding addresses')
    assert.deepEqual([addrs.value, addrs.of], [2, 3], 'the responder nobody mailed is not counted against the invited')
  } finally {
    await sql`delete from feedback`
    await sql`delete from mail_sends`
  }
})

test('the feedback section and the summary agree on a buyer with two passes', async () => {
  const { sql } = demo
  const fk = feedbackKinds(slug)
  const ids = []
  try {
    for (const n of ['Duo One', 'Duo Two']) {
      const [r] = await sql`insert into registrations (email, name, event_slug, status) values ('duo@example.org', ${n}, ${slug}, 'confirmed') returning id`
      await sql`insert into checkins (registration_id, event_slug, desk) values (${r.id}, ${slug}, 'door')`
      await sql`insert into feedback (event_slug, subject_key) values (${slug}, ${`reg:${r.id}`})`
      ids.push(r.id)
    }
    await sql`insert into mail_sends (kind, recipient_key, provider_id) values (${fk.exact}, 'duo@example.org', 'f1')`
    const s = await feedbackSummary({ eventSlug: slug })
    assert.deepEqual([s.respondingInvited, s.invited], [1, 1], 'one address answered, of one invited')
    const rows = section(await buildReport(slug), 'feedback').rows
    const addrs = rows.find((r) => r.label === 'Responding addresses')
    const passes = rows.find((r) => r.label === 'Responses from checked-in passes')
    assert.deepEqual([addrs.value, addrs.of], [s.respondingInvited, s.invited])
    assert.deepEqual([passes.value, passes.of], [s.doorResponses, s.checkedIn])
    assert.deepEqual([passes.value, passes.of].map(Number).every((n) => n >= 0), true)
    assert.equal(passes.value, 2)
  } finally {
    await sql`delete from feedback`
    await sql`delete from mail_sends`
    for (const i of ids) { await sql`delete from checkins where registration_id = ${i}`; await sql`delete from registrations where id = ${i}` }
  }
})

test('a rated warm-up is outside both halves of "Ratings with a comment"', async () => {
  const { sql } = demo
  const [pick] = await sql`
    select session_key, count(*)::int as n from talk_ratings
    where event_slug = ${slug} and comment is not null and btrim(comment) <> ''
    group by session_key order by n desc, session_key limit 1`
  assert.ok(pick, 'the demo has a commented rating')
  const [before] = await sql`select countable from sessions where event_slug = ${slug} and key = ${pick.session_key}`
  try {
    await sql`update sessions set countable = false where event_slug = ${slug} and key = ${pick.session_key}` // now a warm-up
    const [all] = await sql`select count(*)::int as n from talk_ratings where event_slug = ${slug} and comment is not null and btrim(comment) <> ''`
    const rows = section(await buildReport(slug), 'ratings').rows
    const counted = rows.find((r) => r.label === 'Ratings with a comment')
    const ratedByTalk = rows.filter((r) => /: ratings$/.test(r.label)).reduce((a, r) => a + r.value, 0)
    assert.equal(counted.of, ratedByTalk, 'the denominator is the ratings of countable talks')
    assert.equal(counted.value, all.n - pick.n, 'comments on the warm-up are not counted')
    assert.ok(counted.value <= counted.of)
  } finally {
    await sql`update sessions set countable = ${before.countable} where event_slug = ${slug} and key = ${pick.session_key}`
  }
})

test('a small hand-seeded event: every numeric row is within its denominator', async () => {
  const config = await loadConfig()
  const pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  try {
    await ensureForConfig(config)
    const ids = []
    for (const [e, src, st] of [['a@example.org', 'site', 'confirmed'], ['b@example.org', 'ticket9', 'confirmed'], ['b@example.org', 'ticket9', 'confirmed'], ['c@example.org', 'site', 'pending'], ['d@example.org', 'site', 'confirmed']]) {
      ids.push((await pg.query('insert into registrations (email, name, event_slug, source, status) values ($1, $2, $3, $4, $5) returning id', [e, 'Test Person', slug, src, st])).rows[0].id)
    }
    // A confirmed pass and a pending one checked in; a pass that never came, one unmailed, and a pending one all answered.
    await pg.query('insert into checkins (registration_id, event_slug, desk) values ($1, $3, $4), ($2, $3, $4)', [ids[0], ids[3], slug, 'door'])
    await pg.query("insert into mail_sends (kind, recipient_key, provider_id) values ($1, 'a@example.org', 'p'), ($1, 'zz@example.org', 'p')", [`feedback:${slug}`])
    for (const i of [0, 1, 3, 4]) await pg.query('insert into feedback (event_slug, subject_key) values ($1, $2)', [slug, `reg:${ids[i]}`])
    const report = await buildReport(slug)
    let checked = 0
    for (const sec of report.sections) {
      for (const r of sec.rows) {
        if (typeof r.value === 'number' && typeof r.of === 'number') { checked += 1; assert.ok(r.value <= r.of, `${sec.id}: ${r.label} ${r.value} of ${r.of}`) }
      }
    }
    assert.ok(checked > 8)
  } finally {
    _setDbForTests(demo.sql)
  }
})

test('an address counts as sent only when every pass it qualifies with was mailed', async () => {
  const { sql } = demo
  const { eligible } = await import('../lib/certificates/eligible.js')
  const kind = `certificate:${slug}:participation`
  const ids = []
  try {
    for (const n of ['Duo One', 'Duo Two']) {
      const [r] = await sql`insert into registrations (email, name, event_slug, status) values ('duo@example.org', ${n}, ${slug}, 'confirmed') returning id`
      await sql`insert into checkins (registration_id, event_slug, desk) values (${r.id}, ${slug}, 'door')`
      ids.push(r.id)
    }
    const mine = (await eligible(slug, 'participation', { event: getEvent(await loadConfig(), slug) })).people.filter((p) => p.email === 'duo@example.org').map((p) => p.subject)
    assert.deepEqual(mine, ids.map((i) => `reg:${i}`), 'both passes qualify')
    const sentRow = async () => section(await buildReport(slug), 'certificates').rows.find((r) => r.label === 'Participation: addresses sent')

    const before = (await sentRow()).value
    await sql`insert into mail_sends (kind, recipient_key, provider_id, subjects) values (${kind}, 'duo@example.org', 'p1', ${JSON.stringify([mine[0]])})`
    assert.equal((await sentRow()).value, before, 'one of two passes mailed: not sent')
    await sql`update mail_sends set subjects = ${JSON.stringify(mine)} where kind = ${kind}`
    assert.equal((await sentRow()).value, before + 1, 'both mailed: sent')
    await sql`update mail_sends set subjects = null where kind = ${kind}`
    assert.equal((await sentRow()).value, before + 1, 'a row that recorded nothing is taken as complete')
  } finally {
    await sql`delete from mail_sends`
    for (const i of ids) { await sql`delete from checkins where registration_id = ${i}`; await sql`delete from registrations where id = ${i}` }
  }
})
