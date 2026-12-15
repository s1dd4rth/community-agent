// One deployment, many events: nothing recorded for one may show in another.
//
// Two hackathons, h1 and h2, in one database. Every table that belongs to an
// event carries event_slug, every unique is per event, and every lib function
// that reads or writes those tables has to be told which event it is for —
// a call that forgets throws, rather than quietly reading across all of them.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { _resetForTests as resetConfig } from '../lib/config.js'

const rubric = {
  round: 'expo',
  dimensions: [{ id: 'impact', label: 'Impact', weight: 1 }],
}
const hack = (slug, start) => ({
  slug, type: 'hackathon', title: `Hack ${slug}`, start,
  tracks: [{ id: 'open', label: 'Open' }],
  rubric,
  scanKinds: [
    { id: 'checkin', label: 'Check-in', prerequisite: null },
    { id: 'lunch', label: 'Lunch', prerequisite: 'checkin' },
  ],
})
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({
  site: { name: 'Example Community', url: 'https://example.org' },
  timezone: 'Asia/Kolkata',
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [
    hack('h1', '2027-03-06'),
    hack('h2', '2027-09-04'),
    // Mentor notes and the coach without judging: no rubric to read.
    {
      slug: 'm1', type: 'hackathon', title: 'No rubric', start: '2027-11-06',
      modules: { judging: false, coach: true },
      coach: { provider: 'echo' },
    },
  ],
})
resetConfig()

const adapterFor = (pg) => async (strings, ...vals) => {
  const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
  if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
  return (await pg.query(text, vals)).rows
}

const ensureAll = async () => {
  const S = await import('../lib/schema.js')
  await S.ensureSchema()
  await S.ensureScanSchema()
  await S.ensureJudgingSchema()
  await S.ensureModuleSchema({ mentorNotes: true, coach: true })
  await S.ensureFeedbackSchema()
}

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(adapterFor(pg))
  await ensureAll()
})

const teams = await import('../lib/teams.js')
const registrations = await import('../lib/registrations.js')
const scanning = await import('../lib/scanning.js')
const judging = await import('../lib/judging.js')
const ops = await import('../lib/ops.js')
const mentors = await import('../lib/mentors.js')
const coach = await import('../lib/coach/index.js')

/** A validated team of one in an event, with a participant whose code we choose. */
async function teamWith(eventSlug, participantCode, email) {
  const t = await teams.create({ name: `Team in ${eventSlug}`, eventSlug })
  await pg.query(`update teams set status = 'validated' where id = $1`, [t.id])
  await pg.query(
    `insert into participants (event_slug, code, email, name, team_id) values ($1, $2, $3, 'Invented Person', $4)`,
    [eventSlug, participantCode, email, t.id])
  return t
}

test('the same team code can exist in two events', async () => {
  const a = await teams.create({ name: 'Alpha', eventSlug: 'h1' })
  const b = await teams.create({ name: 'Bravo', eventSlug: 'h2' })
  assert.equal(a.code, b.code, 'each event numbers its own teams')

  const inH1 = (await teams.active({ eventSlug: 'h1' })).map((t) => t.name)
  const inH2 = (await teams.active({ eventSlug: 'h2' })).map((t) => t.name)
  assert.ok(inH1.includes('Alpha') && !inH1.includes('Bravo'))
  assert.ok(inH2.includes('Bravo') && !inH2.includes('Alpha'))

  // Archiving h1's team by code leaves h2's team of the same code alone.
  await teams.archive(a.code, { reason: 'test', eventSlug: 'h1', force: true })
  const [{ archived_at: h2Archived }] = (await pg.query(
    `select archived_at from teams where event_slug = 'h2' and code = $1`, [b.code])).rows
  assert.equal(h2Archived, null)
})

test('the same email can be a participant in both events', async () => {
  const email = 'both@example.org'
  await registrations.record({ email, name: 'Both Events', eventSlug: 'h1' })
  await registrations.record({ email, name: 'Both Events', eventSlug: 'h2' })
  const one = await registrations.importPending({ eventSlug: 'h1' })
  const two = await registrations.importPending({ eventSlug: 'h2' })
  assert.equal(one.created, 1)
  assert.equal(two.created, 1, 'the h1 participant is not a match for h2')
  const rows = (await pg.query(
    `select event_slug from participants where lower(email) = $1 order by event_slug`, [email])).rows
  assert.deepEqual(rows.map((r) => r.event_slug), ['h1', 'h2'])
})

test('a scan at h1 never shows in h2\'s presence or ops counts', async () => {
  // The SAME participant code in both events — the case a global lookup gets wrong.
  await teamWith('h1', 'SCAN-0001', 'scan1@example.org')
  await teamWith('h2', 'SCAN-0001', 'scan2@example.org')
  const desk = { name: 'Door', allowed_kinds: [] }

  const before2 = await ops.snapshot({ eventSlug: 'h2' })
  const [r] = await scanning.recordScans(desk, [{ code: 'SCAN-0001', kind: 'checkin', manual: true }], { eventSlug: 'h1' })
  assert.equal(r.status, 'recorded')
  await scanning.recordCrossing('SCAN-0001', 'in', { eventSlug: 'h1' })

  const h1 = await ops.snapshot({ eventSlug: 'h1' })
  const h2 = await ops.snapshot({ eventSlug: 'h2' })
  const checkin = (s) => s.summary.find((k) => k.id === 'checkin').collected
  assert.equal(checkin(h1), 1)
  assert.equal(checkin(h2), checkin(before2), 'an h1 check-in is not an h2 check-in')
  assert.equal(h2.arrived, before2.arrived)
  assert.equal((await ops.presence({ eventSlug: 'h1' })).inside, 1)
  assert.equal((await ops.presence({ eventSlug: 'h2' })).inside, 0)

  // And the same code checks in at h2 on its own: the once-per-kind rule is per event.
  const [again] = await scanning.recordScans(desk, [{ code: 'SCAN-0001', kind: 'checkin', manual: true }], { eventSlug: 'h2' })
  assert.equal(again.status, 'recorded')
})

test('judging scores and normalisation are per event', async () => {
  const t1 = await teamWith('h1', 'JDG-P1', 'j1@example.org')
  const t2 = await teamWith('h2', 'JDG-P2', 'j2@example.org')
  const judge1 = await judging.addJudge('Judge One', { email: 'judge1@example.org', eventSlug: 'h1' })
  const judge2 = await judging.addJudge('Judge Two', { email: 'judge2@example.org', eventSlug: 'h2' })

  const s2 = await judging.submitScore(judge2, { teamCode: t2.code, round: 'expo', values: { impact: 3 }, eventSlug: 'h2' })
  assert.equal(s2.ok, true)
  const before2 = await judging.leaderboard('expo', { eventSlug: 'h2' })

  // A harsh-then-generous judge at h1 would move h2's normalisation if the
  // round mean were taken across events.
  const s1 = await judging.submitScore(judge1, { teamCode: t1.code, round: 'expo', values: { impact: 5 }, eventSlug: 'h1' })
  assert.equal(s1.ok, true)
  const after2 = await judging.leaderboard('expo', { eventSlug: 'h2' })
  assert.deepEqual(after2, before2)
  assert.deepEqual(after2.teams.map((t) => t.team_code), [t2.code])
  assert.deepEqual((await judging.leaderboard('expo', { eventSlug: 'h1' })).teams.map((t) => t.team_name), [t1.name])

  // A judge from h1 cannot score into h2.
  const cross = await judging.submitScore(judge1, { teamCode: t2.code, round: 'expo', values: { impact: 1 }, eventSlug: 'h2' })
  assert.equal(cross.ok, false)
  assert.equal(cross.error, 'wrong_event')
})

test('a call without eventSlug throws', async () => {
  const station = { name: 'Door', allowed_kinds: [] }
  await assert.rejects(() => teams.create({ name: 'Nowhere' }), /eventSlug is required/)
  await assert.rejects(() => scanning.recordScans(station, [{ code: 'X', kind: 'checkin' }]), /eventSlug is required/)
  await assert.rejects(() => judging.submitScore({ id: 1 }, { teamCode: 'X', round: 'expo', values: { impact: 3 } }), /eventSlug is required/)
  await assert.rejects(() => judging.leaderboard('expo'), /eventSlug is required/)
})

test('a station or judge code minted for one event cannot be used at another', async () => {
  const stations = await import('../lib/stations.js')
  const { handle } = await import('../lib/http/app.js')
  const desk = await stations.mint('h1 door', [], { eventSlug: 'h1' })
  const judge = await judging.addJudge('Bound Judge', { email: 'bound@example.org', eventSlug: 'h1' })
  const call = (path, token, body) => handle(new Request('https://example.org' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }))

  // Naming no event: the credential's own answers, though two events scan.
  const own = await call('/api/scan/config', desk.token)
  assert.equal(own.status, 200)
  assert.equal((await own.json()).eventSlug, 'h1')
  // Naming another: refused, and nothing recorded there.
  const other = await call('/api/scan', desk.token, { event: 'h2', scans: [{ code: 'SCAN-0001', kind: 'checkin', manual: true }] })
  assert.equal(other.status, 403)
  assert.equal((await other.json()).error, 'wrong_event')
  const judged = await call('/api/judge?event=h2', judge.token)
  assert.equal(judged.status, 403)
})

test('the feedback response rate counts only the invitations for that event', async () => {
  const { ensureMailModel, recordSend } = await import('../lib/mail/sends.js')
  const feedback = await import('../lib/feedback.js')
  const { handle } = await import('../lib/http/app.js')
  await ensureMailModel()
  process.env.ADMIN_TOKEN = 'event-isolation-admin-token-0000'
  for (const [ev, code] of [['h1', 'FB-0001'], ['h1', 'FB-0002'], ['h2', 'FB-0003'], ['h2', 'FB-0004'], ['h2', 'FB-0005'], ['h2', 'FB-0006']]) {
    await pg.query(`insert into participants (event_slug, code, email, name) values ($1, $2, $3, 'Invited Person')`,
      [ev, code, `${code.toLowerCase()}@example.org`])
    await recordSend('feedback', code, `id-${code}`)
  }
  // A key that is no participant anywhere: a staff address.
  await recordSend('feedback', 'staff@example.org', 'id-staff')
  await feedback.submit('FB-0001', { ratings: { wifi: 4 }, eventSlug: 'h1' })
  await feedback.submit('FB-0003', { ratings: { wifi: 2 }, eventSlug: 'h2' })

  const rate = async (ev) => (await handle(new Request(`https://example.org/api/feedback/summary?event=${ev}`, {
    headers: { authorization: `Bearer ${process.env.ADMIN_TOKEN}` },
  }))).json()
  const h1 = await rate('h1')
  const h2 = await rate('h2')
  assert.equal(h1.responses, 1)
  assert.equal(h1.population, 2, 'h1 invited two people, not seven')
  assert.equal(h1.responseRate, 50)
  assert.equal(h2.population, 4)
  assert.equal(h2.responseRate, 25)
  // The invitation nobody can place is said, not silently dropped or counted.
  assert.equal(h1.unattributed, 1)
  assert.match(h1.populationNote, /1 invitation .* not .* participant/)
})

test('mentor points and the coach tolerate an event with no rubric', async () => {
  const t = await teams.create({ name: 'Unjudged', eventSlug: 'm1' })
  const note = await mentors.save(t.code, { author: 'Mentor', note: 'Good start', eventSlug: 'm1' })
  assert.equal(note.ok, true)
  const points = await mentors.save(t.code, { author: 'Mentor', points: { impact: 4 }, eventSlug: 'm1' })
  assert.equal(points.ok, false)
  assert.match(points.error, /no rubric/)

  let asked = null
  const row = { team_id: t.id, code: t.code, name: t.name, proposal_id: null, fields: { problem: 'p' } }
  const res = await coach.coachOne(row, async (input) => { asked = input; return { verdict: 'ok', feedback: 'f' } }, { eventSlug: 'm1' })
  assert.equal(res.verdict, 'ok')
  assert.equal(asked.rubric, null)
})

test('migration on a buildathon-era database keeps rows', async () => {
  const old = new PGlite()
  // The single-event shapes, as they were created before events existed.
  await old.exec(`
    create table registrations (
      id bigint generated always as identity primary key, external_id text unique,
      email text not null, name text not null, payload jsonb not null default '{}',
      received_at timestamptz not null default now(), imported_at timestamptz);
    create table checkin_desks (
      id bigint generated always as identity primary key, code text not null unique,
      event_slug text not null, name text not null, active boolean not null default true,
      created_at timestamptz not null default now());
    create table teams (
      id bigint generated always as identity primary key, code text unique not null,
      name text not null, track text, status text not null default 'forming',
      is_fixture boolean not null default false, join_code text unique,
      archived_at timestamptz, archived_reason text, attributes jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create unique index teams_join_code_idx on teams (join_code);
    create table participants (
      id bigint generated always as identity primary key, code text unique not null,
      email text not null, name text not null, team_id bigint references teams(id) on delete set null,
      registration_id bigint references registrations(id) on delete set null,
      status text not null default 'active', attributes jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create unique index participants_email_idx on participants (lower(email));
    create table scans (
      id bigint generated always as identity primary key, participant_code text not null,
      kind text not null, station text, scanned_at timestamptz not null default now(),
      client_scan_id text, manual boolean not null default false,
      created_at timestamptz not null default now());
    create unique index scans_once_idx on scans (participant_code, kind);
    create table feedback (
      id bigint generated always as identity primary key, subject_key text not null,
      role text not null default 'participant', ratings jsonb not null default '{}',
      answers jsonb not null default '{}', at timestamptz not null default now());
    create unique index feedback_once_idx on feedback (subject_key);
    insert into teams (code, name, join_code) values ('TEAM-001', 'Old Team', 'ABCDEF');
    insert into participants (code, email, name, team_id) values ('T4G-0001', 'old@example.org', 'Old Person', 1);
    insert into scans (participant_code, kind) values ('T4G-0001', 'checkin');
  `)
  _setDbForTests(adapterFor(old))
  try {
    await ensureAll()
    await ensureAll()   // and again: setup is re-run, and must be idempotent

    const [team] = (await old.query(`select code, name, event_slug from teams`)).rows
    assert.deepEqual(team, { code: 'TEAM-001', name: 'Old Team', event_slug: '' })
    const [person] = (await old.query(`select code, event_slug from participants`)).rows
    assert.deepEqual(person, { code: 'T4G-0001', event_slug: '' })
    assert.equal((await old.query(`select count(*)::int n from scans where event_slug = ''`)).rows[0].n, 1)

    // The old single-column uniques are gone: the same code, join code, email
    // and scan can now exist in a named event beside the old one.
    await old.query(`insert into teams (event_slug, code, name, join_code) values ('h1', 'TEAM-001', 'New Team', 'ABCDEF')`)
    await old.query(`insert into participants (event_slug, code, email, name) values ('h1', 'T4G-0001', 'old@example.org', 'Same Person')`)
    await old.query(`insert into scans (event_slug, participant_code, kind) values ('h1', 'T4G-0001', 'checkin')`)
    // …and the per-event ones hold.
    await assert.rejects(() => old.query(`insert into teams (event_slug, code, name) values ('h1', 'TEAM-001', 'Twin')`))
    await assert.rejects(() => old.query(`insert into participants (event_slug, code, email, name) values ('h1', 'T4G-0009', 'OLD@example.org', 'Twin')`))
    await assert.rejects(() => old.query(`insert into scans (event_slug, participant_code, kind) values ('h1', 'T4G-0001', 'checkin')`))
  } finally {
    _setDbForTests(adapterFor(pg))
  }
})

// I4. A station token or judge code from before events existed has
// event_slug = ''. Treated as "bound to nothing" it worked at EVERY event on
// the deployment; docs/MIGRATION.md says it is refused, and now it is.
test('I4: a pre-upgrade station token (event_slug \'\') is refused with credential_needs_event', async () => {
  const stations = await import('../lib/stations.js')
  const { handle } = await import('../lib/http/app.js')
  const desk = await stations.mint('old door', [], { eventSlug: 'h1' })
  await pg.query("update stations set event_slug = '' where id = $1", [desk.id])
  const call = (path, body) => handle(new Request('https://example.org' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${desk.token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }))
  for (const [what, r] of [
    ['config, naming none', await call('/api/scan/config')],
    ['config at h1', await call('/api/scan/config?event=h1')],
    ['config at h2', await call('/api/scan/config?event=h2')],
    ['scan at h2', await call('/api/scan?event=h2', { scans: [{ code: 'X', kind: 'checkin' }] })],
  ]) {
    assert.equal(r.status, 403, what)
    const b = await r.json()
    assert.equal(b.ok, false, what)
    assert.equal(b.error, 'credential_needs_event', what)
    assert.match(b.message, /issue a new one/, what)
    assert.match(b.message, /docs\/MIGRATION\.md/, what)
  }
  const before = (await pg.query('select count(*)::int n from scans')).rows[0].n
  await assert.rejects(() => scanning.recordScans({ ...desk, event_slug: '' }, [{ code: 'X', kind: 'checkin' }], { eventSlug: 'h2' }),
    /issued before events existed/)
  assert.equal((await pg.query('select count(*)::int n from scans')).rows[0].n, before)
})

test('I4: a pre-upgrade judge code (event_slug \'\') is refused with credential_needs_event', async () => {
  const { handle } = await import('../lib/http/app.js')
  const t = await teamWith('h2', 'OLDJ-P1', 'oldj@example.org')
  const judge = await judging.addJudge('Old Judge', { email: 'oldjudge@example.org', eventSlug: 'h1' })
  await pg.query("update judges set event_slug = '' where id = $1", [judge.id])
  const call = (path, body) => handle(new Request('https://example.org' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${judge.token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }))
  for (const [what, r] of [
    ['list, naming none', await call('/api/judge')],
    ['list at h2', await call('/api/judge?event=h2')],
    ['score at h2', await call('/api/judge', { event: 'h2', team_code: t.code, values: { impact: 4 } })],
  ]) {
    assert.equal(r.status, 403, what)
    const b = await r.json()
    assert.equal(b.error, 'credential_needs_event', what)
    assert.match(b.message, /issue a new one/, what)
  }
  const direct = await judging.submitScore({ ...judge, event_slug: '' }, { teamCode: t.code, round: 'expo', values: { impact: 4 }, eventSlug: 'h2' })
  assert.deepEqual(direct, { ok: false, error: 'credential_needs_event' })
  assert.equal((await pg.query('select count(*)::int n from scores where judge_id = $1', [judge.id])).rows[0].n, 0)
})
