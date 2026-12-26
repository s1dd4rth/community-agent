// The seeded demo, booted for real: PGlite in process, the example config.
//
// `npm run demo` is the first thing a visitor runs. It has to show every kind of
// event the config names, not only the hackathon it grew out of, and nothing it
// seeds may look like a real person's address.
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DEMO_MODE = '1' // the tour page is registered only in demo mode
const { startDemo, applyDemoEnv } = await import('../lib/demo.js')
applyDemoEnv()
const { handle } = await import('../lib/http/app.js')
const { loadConfig } = await import('../lib/config.js')
const { listEvents } = await import('../lib/events.js')

const boot = startDemo()

test('the demo seeds every event in the example config', async () => {
  const { sql } = await boot
  const events = listEvents(await loadConfig())
  assert.ok(events.length >= 3, 'the example config names a meetup, a conference and a hackathon')
  for (const e of events) {
    const [{ n }] = await sql`select count(*)::int as n from registrations where event_slug = ${e.slug}`
    assert.ok(n > 0, `${e.slug} (${e.type}) has registrations`)
  }
  for (const e of events.filter((x) => x.type !== 'hackathon')) {
    const [{ n }] = await sql`select count(*)::int as n from checkins where event_slug = ${e.slug}`
    assert.ok(n > 0, `${e.slug} (${e.type}) has door check-ins`)
    const [{ r }] = await sql`select count(*)::int as r from registrations where event_slug = ${e.slug}`
    assert.ok(n < r, `${e.slug}: not everybody who registered turned up`)
  }
  const hack = events.find((e) => e.type === 'hackathon')
  const [{ n: teams }] = await sql`select count(*)::int as n from teams where event_slug = ${hack.slug}`
  assert.ok(teams > 0, 'the hackathon has teams')
})

test('demo names and addresses are invented', async () => {
  const { sql } = await boot
  const emails = [
    ...(await sql`select email from registrations`),
    ...(await sql`select email from participants`),
    ...(await sql`select email from judges where email is not null`),
    ...(await sql`select email from speakers where email is not null`),
    ...(await sql`select email from volunteers`),
  ].map((r) => r.email)
  assert.ok(emails.length > 0)
  const real = emails.filter((e) => !/@example\.org$/.test(e))
  assert.deepEqual(real, [], 'every seeded address ends @example.org')
})

test('a fresh clone with no config of its own demos the example', async () => {
  const { demoConfig } = await import('../lib/demo.js')
  const { mkdtempSync, writeFileSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'demo-config-'))
  // Nothing set, no community.config.js: the committed example.
  const example = demoConfig({ env: {}, cwd: dir })
  assert.match(example, /community\.config\.example\.js$/)
  assert.ok(existsSync(example), 'the package\'s own example, wherever the demo is started from')
  // An organiser's own config, or an explicit choice, is left alone.
  assert.equal(demoConfig({ env: { COMMUNITY_CONFIG: 'mine.js' }, cwd: dir }), null)
  assert.equal(demoConfig({ env: { COMMUNITY_CONFIG_JSON: '{}' }, cwd: dir }), null)
  writeFileSync(join(dir, 'community.config.js'), 'export default {}')
  assert.equal(demoConfig({ env: {}, cwd: dir }), null)
})

test('DEMO_MODE is on only for 1 or true', async () => {
  const { demoOn } = await import('../lib/demo-mode.js')
  for (const v of ['1', 'true', 'TRUE', 'True']) assert.equal(demoOn({ DEMO_MODE: v }), true, v)
  for (const v of [undefined, '', '0', 'false', 'FALSE', 'no', 'off']) assert.equal(demoOn({ DEMO_MODE: v }), false, String(v))
})

// ── the conference day ──────────────────────────────────────────────────────

const conference = async () => {
  const { sql, credentials } = await boot
  return { sql, c: credentials.conference, slug: credentials.conference.event }
}

test('the demo seeds a conference whose day app returns sessions and scans', async () => {
  const { sql, c, slug } = await conference()
  const n = async (q) => (await q)[0].n
  assert.ok(await n(sql`select count(*)::int as n from sessions where event_slug = ${slug}`) >= 5, 'agenda from config')
  assert.ok(await n(sql`select count(*)::int as n from speakers where event_slug = ${slug}`) >= 3, 'speakers from config')
  assert.equal(await n(sql`select count(*)::int as n from registrations where event_slug = ${slug}`), 40)
  const scans = await n(sql`select count(*)::int as n from talk_scans where event_slug = ${slug}`)
  assert.ok(scans >= 250 && scans <= 350, `about 300 talk scans, got ${scans}`)
  assert.ok(await n(sql`select count(*)::int as n from talk_scans where event_slug = ${slug} and note = 'early'`) > 0, 'some early scans')
  const open = await n(sql`
    select count(*)::int as n from talk_scans i where i.event_slug = ${slug} and i.action = 'in'
    and not exists (select 1 from talk_scans o where o.event_slug = i.event_slug and o.registration_id = i.registration_id
                    and o.session_key = i.session_key and o.action = 'out')`)
  assert.ok(open > 0, 'some check-ins with no check-out')
  assert.equal(await n(sql`select count(*)::int as n from talk_scans where event_slug = ${slug} and via <> 'pass'`), 0, 'made through the pass path')
  assert.equal(await n(sql`select count(*)::int as n from talk_ratings where event_slug = ${slug}`), 60)
  assert.equal(await n(sql`select count(*)::int as n from missed_scans where event_slug = ${slug}`), 3)
  assert.equal(await n(sql`select count(*)::int as n from volunteers where event_slug = ${slug}`), 2)
  const roles = (await sql`select role from crew_links where event_slug = ${slug} and revoked_at is null`).map((r) => r.role)
  assert.ok(roles.includes('hall') && roles.includes('control'))

  // npm run demo, then GET /api/day with the demo pass.
  const res = await handle(new Request('http://x.test/api/day', { headers: { authorization: `Bearer ${c.pass.token}` } }))
  assert.equal(res.status, 200)
  const day = await res.json()
  assert.ok(day.sessions.length >= 5)
  assert.ok(day.scans.length > 0, 'the demo attendee has scans')
  assert.ok(day.ratings.length > 0)
})

test("the demo's ratings summary has denominators", async () => {
  const { slug } = await conference()
  const { summary } = await import('../lib/ratings.js')
  const rows = await summary(slug)
  assert.ok(rows.length >= 4)
  const rated = rows.filter((r) => r.ratings > 0)
  assert.ok(rated.length >= 3)
  for (const r of rated) assert.ok(r.checked_in >= r.ratings, `${r.session_key}: ${r.ratings} ratings of ${r.checked_in} checked in`)
})

test('the demo home links the pass, day app, both crew links and the hall poster codes', async () => {
  const { c } = await conference()
  const res = await handle(new Request('http://x.test/demo'))
  const page = await res.text()
  const { hallCode } = await import('../lib/talks.js')
  for (const href of [c.pass.url, c.day, c.hallCrew, c.controlCrew]) {
    assert.ok(page.includes(`href="${href.replace(/&/g, '&amp;')}"`), `links ${href}`)
  }
  assert.ok(c.posters.length >= 2)
  for (const p of c.posters) {
    for (const a of ['in', 'out']) {
      assert.equal(p[a], `/day?h=${encodeURIComponent(hallCode(c.event, p.hall, a))}`)
      assert.ok(page.includes(`href="${p[a]}"`), `links the ${a} poster for ${p.hall}`)
    }
  }
})

test('a conference with no agenda of its own still gets the example day', async () => {
  // What `init --type conference` writes: talk check-in on, no agenda block.
  const { execFileSync } = await import('node:child_process')
  const script = `
    process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({ timezone: 'Asia/Kolkata', site: { name: 'Bare', url: 'https://example.org' }, mail: { from: 'Bare <hello@example.org>', provider: 'console' },
      events: [{ slug: 'bare-conf', type: 'conference', title: 'Bare Conf', start: '2031-01-10' }] })
    const { startDemo, applyDemoEnv } = await import('./lib/demo.js')
    applyDemoEnv()
    const { sql, credentials } = await startDemo()
    const [{ n }] = await sql\`select count(*)::int as n from talk_scans where event_slug = 'bare-conf'\`
    console.log(JSON.stringify({ event: credentials.conference?.event, n }))
    process.exit(0)`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', env: { ...process.env, COMMUNITY_CONFIG: '' } })
  const got = JSON.parse(out.trim().split('\n').pop())
  assert.equal(got.event, 'bare-conf')
  assert.ok(got.n > 200)
})

test("the demo's 60 ratings come from many people, and the demo pass has one", async () => {
  const { sql, c, slug } = await conference()
  const [{ n }] = await sql`select count(distinct registration_id)::int as n from talk_ratings where event_slug = ${slug}`
  assert.ok(n >= 30, `ratings from ${n} people`)
  const [{ mine }] = await sql`select count(*)::int as mine from talk_ratings where event_slug = ${slug} and registration_id = ${c.pass.id}`
  assert.ok(mine >= 1, 'the tour pass has a rating')
})

test("a user's own config never supplies the demo day's agenda or speakers", async () => {
  const { execFileSync } = await import('node:child_process')
  // An agenda with no sessions and a speaker with a real-looking address.
  const script = `
    process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({ timezone: 'Asia/Kolkata', site: { name: 'Mine', url: 'https://example.org' }, mail: { from: 'Mine <hello@example.org>', provider: 'console' },
      events: [{ slug: 'my-conf', type: 'conference', title: 'My Conf', start: '2031-01-10',
        agenda: { halls: [{ key: 'only', name: 'Only Hall' }], speakers: [{ key: 'real', name: 'Real Person', email: 'real.person@gmail.com' }], sessions: [] } }] })
    const { startDemo, applyDemoEnv } = await import('./lib/demo.js')
    applyDemoEnv()
    const { sql, credentials } = await startDemo()
    const emails = (await sql\`select email from speakers where email is not null\`).map((r) => r.email)
    const [{ n }] = await sql\`select count(*)::int as n from talk_scans where event_slug = 'my-conf'\`
    console.log(JSON.stringify({ event: credentials.conference?.event, n, emails }))
    process.exit(0)`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', env: { ...process.env, COMMUNITY_CONFIG: '' } })
  const got = JSON.parse(out.trim().split('\n').pop())
  assert.equal(got.event, 'my-conf')
  assert.ok(got.n > 200, 'scans seeded despite the empty agenda')
  assert.ok(got.emails.length > 0 && got.emails.every((e) => e.endsWith('@example.org')), `only invented speakers: ${got.emails}`)
})

// ── the three tours ─────────────────────────────────────────────────────────

test('the demo home opens with one tour per event type, every link working', async () => {
  const { credentials } = await boot
  const page = await (await handle(new Request('http://x.test/demo'))).text()
  assert.match(page, /Three tours/)
  const events = listEvents(await loadConfig())
  for (const type of ['meetup', 'conference', 'hackathon']) {
    const e = events.find((x) => x.type === type)
    assert.ok(page.includes(`id="tour-${type}"`), `a ${type} tour`)
    assert.ok(page.includes(`href="/demo/report?event=${e.slug}"`), `${type}: links its report`)
  }
  // The conference tour ends at a certificate that really is a PDF.
  const cert = credentials.conference.certificate
  assert.match(cert, /^\/certificate\?e=/)
  assert.ok(page.includes(`href="${cert.replace(/&/g, '&amp;')}"`), 'the tour links the certificate')
  const res = await handle(new Request(`http://x.test${cert}`))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString(), '%PDF')
})

test('the demo report reads as the CLI report does, for every event, and 404s for a stranger', async () => {
  for (const e of listEvents(await loadConfig())) {
    const res = await handle(new Request(`http://x.test/demo/report?event=${e.slug}`))
    assert.equal(res.status, 200, e.slug)
    assert.match(res.headers.get('content-type'), /^text\/plain/)
    assert.match(await res.text(), new RegExp(`Post-event report: .* \\(${e.slug}\\)`))
  }
  assert.equal((await handle(new Request('http://x.test/demo/report?event=nope'))).status, 404)
  assert.equal((await handle(new Request('http://x.test/demo/report'))).status, 404)
})

test("the hackathon's door count agrees with its badge scans", async () => {
  const { sql, credentials } = await boot
  const slug = credentials.event
  const [{ n: doors }] = await sql`select count(*)::int as n from checkins where event_slug = ${slug}`
  const [{ n: scans }] = await sql`select count(distinct participant_code)::int as n from scans where event_slug = ${slug} and kind = 'checkin'`
  const [{ n: regs }] = await sql`select count(*)::int as n from registrations where event_slug = ${slug}`
  assert.equal(doors, scans, 'one door check-in per participant who was scanned in')
  assert.ok(doors > 0 && doors < regs)
})

test('the tour pass has a talk it checked in to and has not rated, and the tour says where to rate', async () => {
  const { sql, credentials } = await boot
  const c = credentials.conference
  const [{ n: rated }] = await sql`select count(*)::int as n from talk_ratings where event_slug = ${c.event}`
  assert.equal(rated, 60, 'still 60 ratings in all')
  const res = await handle(new Request('http://x.test/api/day', { headers: { authorization: `Bearer ${c.pass.token}` } }))
  const day = await res.json()
  const done = new Set(day.ratings.map((r) => r.session_key))
  const countable = new Set(day.sessions.filter((x) => x.countable).map((x) => x.key))
  const open = day.scans.filter((x) => x.action === 'in' && countable.has(x.session_key) && !done.has(x.session_key))
  assert.ok(open.length > 0, 'a checked-in talk waiting for a rating')
  assert.ok(day.ratings.length > 0, 'and some already rated')
  const page = await (await handle(new Request('http://x.test/demo'))).text()
  assert.match(page, /rate/i)
  assert.match(page, /one talk is left to rate/)
})
