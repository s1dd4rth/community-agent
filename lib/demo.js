// Every event in the config, in memory, so the platform can be tried without a
// database: the hackathon with teams, scans, judging and feedback, and each
// meetup and conference with registrations and door check-ins.
//
// WHY THIS EXISTS. "Designs proven at a 1,031-registration event, implementation
// has run zero events" is an honest thing to put in a README and a hard thing to
// evaluate. Anyone deciding whether to run their event on this has to provision
// Postgres, set six environment variables and seed a roster before they can see
// a single screen. Most people will not, and the ones who do deserve to find out
// in a minute rather than an afternoon.
//
// So: DEMO_MODE=1 (or true; see demo-mode.js) and everything works. Registration through judging, the ops
// screen with real counts, a scanner that refuses a second helping of lunch.
//
// HOW. PGlite is Postgres compiled to WASM — the real engine, in process, no
// server. Which means the demo runs the platform's ACTUAL queries against the
// platform's ACTUAL schema. A hand-written fake that pattern-matches SQL would
// have been smaller and would have drifted from the real thing within a month,
// and a demo that quietly diverges from the product is worse than no demo.
//
// It is an optionalDependency, loaded here and nowhere else. A deployment that
// does not set DEMO_MODE never imports it.
//
// EVERYTHING IN HERE IS INVENTED. No participant of any real event appears, the
// data resets on every cold start, and nothing a visitor does can outlive their
// session. That is the point: there is no database to leak and no junk to clear
// out afterwards.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { _setDbForTests } from './db.js'
import { adapter } from './db-pglite.js'

// The admin token is the one credential the environment supplies. Station
// tokens and judge codes are MINTED BY THE PLATFORM — mint() and addJudge()
// generate their own and hand them back, and passing our own in was the first
// thing this got wrong. The demo publishes what it was given rather than what
// it hoped for, which is also a more honest demonstration.
//
// NEVER THE REAL ONE. The tour prints the admin token on the front page and
// signs links with the badge secret, so a demo started in a project that has
// run `init` used to publish that project's real ADMIN_TOKEN and sign with its
// real BADGE_SECRET. The demo's own values are always used instead.
export const DEMO_ADMIN_TOKEN = 'demo-admin-do-not-reuse'
export const DEMO_BADGE_SECRET = 'demo-badge-secret-do-not-reuse'

/**
 * The environment a demo runs with, whatever .env or the shell said: the
 * demo's own admin token and badge secret, and the console mail provider, so
 * nothing the demo does can reach a real inbox.
 */
export function applyDemoEnv(env = process.env) {
  env.ADMIN_TOKEN = DEMO_ADMIN_TOKEN
  env.BADGE_SECRET = DEMO_BADGE_SECRET
  env.MAIL_PROVIDER = 'console'
  return env
}

// A problem and a solution are different sentences. They were seeded as the
// SAME string, with target_users set to the literal text 'Named in the
// proposal', which was invisible until the team page put the fields on screen
// next to each other and the demo appeared to be showing a team that had filled
// the same answer in twice.
const TEAMS = [
  ['DEMO-01', 'Kaveri Collective', 'health',
    'A diabetic foot ulcer is painless until it is serious, so the first sign is usually a wound.',
    'A wearable that tells a diabetic when an ulcer is forming, from temperature alone.',
    'People with diabetic neuropathy who check their feet by eye, if at all.'],
  ['DEMO-02', 'Signal & Noise', 'cities',
    'Three buses arrive together and then none for forty minutes, and the operator sees only the timetable.',
    'Bus bunching on one corridor, measured from the operator\'s own GPS feed.',
    'The depot controller deciding whether to hold a bus.'],
  ['DEMO-03', 'Field Notes', 'hunger',
    'Farmers sell at whatever the buyer says the price is, because nobody at the market can check.',
    'A price board for a village market, spoken rather than typed.',
    'Growers who cannot read the board and buy on trust.'],
  ['DEMO-04', 'Paper Trail', 'institutions',
    'Grant applications go quiet and nobody can say which ones or for how long.',
    'Which grant applications have sat untouched longest, and why.',
    'The officer who has to answer for the backlog.'],
  ['DEMO-05', 'Second Opinion', 'health',
    'A health worker three hours from a doctor has to decide who travels today.',
    'Triage questions a health worker can ask when the doctor is far away.',
    'Village health workers with a phone and no signal guarantee.'],
  ['DEMO-06', 'Low Tide', 'cities',
    'Flood warnings go out to the whole city at once, so the streets that flood first hear it last.',
    'Where a flood warning should be sent first, from drain-level sensors.',
    'Ward officers deciding which street to clear.'],
]

const NAMES = [
  'Anitha R', 'Bharath S', 'Chithra M', 'Dinesh K', 'Eswari P', 'Farhan A',
  'Gayathri N', 'Harish V', 'Ishwarya T', 'Jagan M', 'Kavya S', 'Lokesh B',
  'Meena R', 'Naveen J', 'Oviya K', 'Prakash D', 'Ramya S', 'Sathish N',
  'Tamilarasi V', 'Uday R', 'Vaishnavi M', 'Yuvan S', 'Zara N', 'Arjun P',
  // Two more than the twenty-four on teams, for the people who have not formed
  // one yet. Without these the list wraps and the demo shows two participants
  // called Anitha R — which, in a platform whose recurring real problem is one
  // human appearing twice, reads as a bug rather than a fixture.
  'Bhavana L', 'Charan T',
]

// Invented too. Real institutions in a fixture read as real people's data.
const COLLEGES = [
  'Riverside Institute of Technology', 'Northbank College of Engineering',
  'Old Mill Polytechnic', 'Harbour Road University',
]

let started = null

/**
 * Which config a demo should read when the organiser has not chosen one.
 *
 * A fresh clone has no community.config.js (it is gitignored), and the demo is
 * the first thing anybody runs — so it used to stop on "No config at …" before
 * showing a single screen. With nothing set and no file of their own, the demo
 * reads the committed example. An organiser's own config, or an explicit
 * COMMUNITY_CONFIG / COMMUNITY_CONFIG_JSON, is never overridden.
 *
 * @returns {string | null} the example's absolute path, or null to leave the choice alone.
 */
export function demoConfig({ env = process.env, cwd = process.cwd() } = {}) {
  if (env.COMMUNITY_CONFIG || (env.COMMUNITY_CONFIG_JSON || '').trim()) return null
  if (existsSync(join(cwd, 'community.config.js'))) return null
  return fileURLToPath(new URL('../community.config.example.js', import.meta.url))
}

/**
 * Boot the demo. Idempotent: a serverless instance handling its second request
 * must not rebuild the world, and a cold start must not race itself.
 */
export async function startDemo() {
  if (started) return started
  started = (async () => {
    // The demo signs links and passes with its own secret and mails nowhere, whoever started it.
    applyDemoEnv()
    let PGlite
    try {
      ({ PGlite } = await import('@electric-sql/pglite'))
    } catch (e) {
      throw new Error(
        'DEMO_MODE needs @electric-sql/pglite, which is not installed. '
        + 'Run `npm install` without --no-optional, or unset DEMO_MODE to use a real DATABASE_URL. '
        + `Original error: ${e.message}`,
      )
    }

    const pg = new PGlite()
    const sql = adapter(pg)
    _setDbForTests(sql)

    const S = await import('./schema.js')
    await S.ensureSchema()
    await S.ensureScanSchema()
    await S.ensureJudgingSchema()
    await S.ensureFeedbackSchema()
    await S.ensureModuleSchema({ mentorNotes: true, coach: false })
    // The send ledger. bin/setup.mjs creates this and the demo did not, so
    // /api/feedback/summary — which takes its DENOMINATOR from the ledger,
    // meaning invitations that actually went out — died on a missing table.
    // A screen that exists to put the response rate first cannot work without
    // knowing how many people were asked.
    const { ensureMailModel } = await import('./mail/sends.js')
    await ensureMailModel()

    // The conference-day tables (agenda, talk scans, ratings, missed reports, speakers, crew) for
    // whichever events have those features on.
    const { loadConfig } = await import('./config.js')
    await S.ensureForConfig(await loadConfig())

    const credentials = await seed(sql)
    credentials.desks = await seedDoors(sql, credentials.event)
    credentials.conference = await seedConference()
    return { sql, pg, credentials }
  })()
  return started
}

/**
 * The event the hackathon seed goes under: the one event that judges, or null
 * when there is none (a conference or meetup config, as `init` writes) or more
 * than one. Without it the demo still starts, and every event gets a door.
 */
async function demoEventSlug() {
  const { loadConfig } = await import('./config.js')
  const { pickEvent } = await import('./events.js')
  return pickEvent(await loadConfig(), null, 'judging').slug || null
}

// A hackathon participant arrived through the registration form like anybody
// else, so the registration log has a row for each one and the participant
// points back at it — the shape `import` leaves behind on a real event.
async function registered(n, name, eventSlug) {
  const { record } = await import('./registrations.js')
  return record({
    email: `demo${n + 1}@example.org`,
    name,
    eventSlug,
    payload: { organisation: COLLEGES[n % COLLEGES.length] },
  })
}

async function seed(sql) {
  const teams = await import('./teams.js')
  const stations = await import('./stations.js')
  const judging = await import('./judging.js')
  const proposals = await import('./proposals.js')
  const eventSlug = await demoEventSlug()
  if (!eventSlug) {
    return {
      event: null, admin: DEMO_ADMIN_TOKEN, station: null, lunch: null, judge: null,
      participant: null, unattached: null,
    }
  }

  let n = 0
  const made = []
  for (const [, name, track, problem, solution, users] of TEAMS) {
    // create() assigns the code itself; taking the one it returns is the only
    // way to refer to the team afterwards.
    const t = await teams.create({ name, track, eventSlug })
    made.push(t)
    for (let i = 0; i < 4; i++) {
      const person = NAMES[n % NAMES.length]
      const reg = await registered(n, person, eventSlug)
      await sql`
        insert into participants (event_slug, code, email, name, team_id, registration_id, attributes)
        values (${eventSlug}, ${`DEMO-P${String(n + 1).padStart(3, '0')}`}, ${reg.email},
                ${person}, ${t.id}, ${reg.id},
                ${JSON.stringify({ institution: COLLEGES[n % COLLEGES.length] })}::jsonb)`
      n++
    }
    await proposals.submit(t.code, { problem, target_users: users, solution }, { eventSlug })
    await sql`update teams set status = 'validated' where id = ${t.id}`
  }

  // Two people not on a team, because that is where every participant actually
  // starts and a demo where everybody is already sorted cannot show it. One
  // will be handed out by the tour so a visitor can form a team themselves.
  for (let i = 0; i < 2; i++) {
    const person = NAMES[n % NAMES.length]
    const reg = await registered(n, person, eventSlug)
    await sql`
      insert into participants (event_slug, code, email, name, team_id, registration_id, attributes)
      values (${eventSlug}, ${`DEMO-P${String(n + 1).padStart(3, '0')}`}, ${reg.email},
              ${person}, null, ${reg.id},
              ${JSON.stringify({ institution: COLLEGES[n % COLLEGES.length] })}::jsonb)`
    n++
  }

  // A station token is not the admin token, and the demo should show that: this
  // one records a scan and can do nothing else.
  const checkin = await stations.mint('Check-in', ['checkin'], { eventSlug })
  const lunch = await stations.mint('Lunch — Day 1', ['lunch_d1'], { eventSlug })

  // A weekend that already happened, so the ops screen has something to say.
  // The gaps are deliberate: a screen where every number is 100% teaches nobody
  // how to read it.
  const people = await sql`select code, registration_id from participants order by code`
  const arrived = people.slice(0, Math.ceil(people.length * 0.75))
  for (const p of arrived) {
    await sql`insert into scans (event_slug, participant_code, kind, station, scanned_at)
              values (${eventSlug}, ${p.code}, 'checkin', ${checkin.name}, now() - interval '9 hours')`
    // The same arrival in the door's own ledger, which is what the report's "Door check-ins"
    // reads. Without it the ops screen said 20 had arrived while the report said 0 of 26.
    await sql`insert into checkins (registration_id, event_slug, desk, manual, checked_in_at)
              values (${p.registration_id}, ${eventSlug}, ${checkin.name}, false, now() - interval '9 hours')`
  }
  for (const p of arrived.slice(0, Math.ceil(arrived.length * 0.8))) {
    await sql`insert into scans (event_slug, participant_code, kind, station, scanned_at)
              values (${eventSlug}, ${p.code}, 'lunch_d1', ${lunch.name}, now() - interval '4 hours')`
  }

  // Judging part-done. A leaderboard mid-round is more informative than a
  // finished one: it shows coverage, which is the thing panels get wrong.
  const judge = await judging.addJudge('Demo Judge', { email: 'judge@example.org', eventSlug })
  const dims = ['impact', 'progress', 'technical', 'deployability', 'collaboration']
  for (const [i, t] of made.slice(0, 4).entries()) {
    await judging.submitScore(judge, {
      teamCode: t.code,
      round: 'expo',
      values: Object.fromEntries(dims.map((d, j) => [d, 3 + ((i + j) % 3)])),
      notes: 'Demo scorecard — invented, for illustration.',
      eventSlug,
    })
  }

  // Record an invitation for everybody, so the summary has a real denominator.
  // Without it the response rate is null and the page cannot demonstrate the
  // one thing it is built around.
  const { recordSend } = await import('./mail/sends.js')
  for (const p of people) await recordSend(`feedback:${eventSlug}`, p.code, `demo-${p.code}`)

  // Some feedback, so the summary screen has something to say.
  //
  // questions() returns an OBJECT — { ratings: [[id,label]…], open: [[id,label]…] }
  // — and the first version of this checked `qs.length`, which is undefined on
  // an object, so the loop never ran and the demo seeded no feedback at all. A
  // .catch() around the submit hid it. Both are gone.
  const fb = await import('./feedback.js')
  const qs = await fb.questions(eventSlug)
  const ratingIds = (qs.ratings || []).map(([id]) => id)
  const openIds = (qs.open || []).map(([id]) => id)

  // Deliberately uneven. A screen built to show a DISTRIBUTION beside every
  // mean teaches nothing if every score is a 4: the venue is the weak one here
  // and somebody says why, which is the shape real feedback arrives in.
  const WORDS = [
    'Check-in was the fastest I have been through at any event. Nothing to fix there.',
    'Nowhere to plug in. We spent half an hour hunting for a socket and gave up.',
    'Mentors were generous with time. The one who sat with us on the data model changed our week.',
    'Power. Please. Four teams were sharing one extension lead by Saturday night.',
  ]
  for (const [i, p] of people.slice(0, 14).entries()) {
    const ratings = Object.fromEntries(ratingIds.map((id) => [
      id,
      // Venue drags; everything else sits high with a bit of spread.
      id === 'venue' ? [2, 3, 2, 4, 3][i % 5] : [4, 5, 4, 5, 3][i % 5],
    ]))
    const answers = i < WORDS.length ? { [openIds[1] || 'friction']: WORDS[i] } : {}
    await fb.submit(p.code, { ratings, answers, eventSlug })
  }

  // A participant to demonstrate the two signed-link screens with. The tour
  // used to link to /feedback bare, which renders the broken-link apology —
  // it advertised a screen and then told every visitor their link was invalid.
  const [subject] = await sql`
    select p.code, p.name, t.code as team from participants p
    join teams t on t.id = p.team_id order by p.code limit 1`
  const [unattached] = await sql`
    select code, name from participants where team_id is null and status = 'active'
    order by code limit 1`

  return {
    event: eventSlug,
    admin: DEMO_ADMIN_TOKEN,
    station: { name: checkin.name, token: checkin.token },
    lunch: { name: lunch.name, token: lunch.token },
    judge: { name: judge.name, code: judge.token },
    participant: subject || null,
    unattached: unattached || null,
  }
}

// ── meetups and conferences ─────────────────────────────────────────────────
//
// Every other event in the config gets a door: a list of people who registered
// and the subset who turned up. The rate differs by event on purpose — a free
// evening loses more of its sign-ups than a day people planned around — so the
// dashboard shows two different denominators rather than one number twice.

const DOOR_NAMES = [
  'Aaron Pike', 'Beatriz Lowe', 'Chen Wardell', 'Dara Okonma', 'Elif Marsh',
  'Femi Rotherham', 'Greta Vance', 'Hamza Quill', 'Ines Calder', 'Jonah Brask',
  'Kiri Ashby', 'Luca Fenwick', 'Maya Ortolan', 'Nils Garrow', 'Odile Pennant',
  'Priya Danvers', 'Quentin Hale', 'Rosa Ibbot', 'Samir Coyle', 'Tove Lindqvist',
  'Uma Kestrel', 'Vik Morrow', 'Wren Abbot', 'Xavi Tollan', 'Yara Selwyn',
  'Zeno Harker', 'Amara Bliss', 'Bram Ettrick', 'Cleo Fairley', 'Dev Ramsay',
]

const ORGANISATIONS = ['Northbank Labs', 'Self-employed', 'Harbour Health', 'A student', 'Tinplate Studio']

// [share of DOOR_NAMES who register, share of those who turn up]
const DOOR_SHAPE = { meetup: [0.6, 0.55], conference: [1, 0.8] }

async function seedDoors(sql, hackathonSlug) {
  const { loadConfig } = await import('./config.js')
  const { listEvents } = await import('./events.js')
  const { record } = await import('./registrations.js')
  const { createDesk } = await import('./checkin.js')

  const desks = []
  for (const e of listEvents(await loadConfig())) {
    // The hackathon seeded above has its registrations already.
    if (e.slug === hackathonSlug || !e.modules?.registration) continue
    const [regShare, showShare] = DOOR_SHAPE[e.type] || DOOR_SHAPE.meetup
    const people = DOOR_NAMES.slice(0, Math.round(DOOR_NAMES.length * regShare))
    const regs = []
    for (const [i, name] of people.entries()) {
      const handle = name.toLowerCase().replace(/[^a-z]+/g, '.')
      regs.push(await record({
        email: `${handle}@example.org`,
        name,
        eventSlug: e.slug,
        payload: { organisation: ORGANISATIONS[i % ORGANISATIONS.length] },
      }))
    }
    if (!e.modules?.checkin) continue
    const desk = await createDesk({ eventSlug: e.slug, name: 'Front door' })
    desks.push({ event: e.slug, title: e.title, code: desk.code })
    for (const r of regs.slice(0, Math.round(regs.length * showShare))) {
      await sql`
        insert into checkins (registration_id, event_slug, desk, manual)
        values (${r.id}, ${e.slug}, ${desk.name}, false)`
    }
  }
  return desks
}

// ── the conference day ──────────────────────────────────────────────────────
//
// The first conference with talk check-in on gets its day: the agenda and speakers from the
// config (or, when the demo is not running on the example config, the example's own agenda and speakers) (the same sync `setup` runs), 40 invented registrations, about 300 talk scans made
// through recordScans with real signed hall codes, 60 ratings, 3 missed reports, 2 volunteers and
// a hall and a control crew link.
//
// TIMES COME FROM THE AGENDA, NOT THE CLOCK. The demo runs on any date and the example agenda is
// in 2027, so every scan is placed relative to its session's real start and end, and the "now"
// handed to recordScans, recordRatings and report is half an hour after the last session ends.
// Nothing here is clamped as a future time and nothing depends on today's date.

const EXTRA_NAMES = [
  'Idris Calloway', 'Joss Brennan', 'Kalinda Voss', 'Lior Penhale', 'Marguerite Dunn',
  'Nikolai Fenn', 'Oona Ballantyne', 'Pascal Rudge', 'Quill Archer', 'Sabine Tolliver',
]

// A small deterministic generator, so two starts of the demo seed the same day.
const lcg = (seed) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
const MIN = 60_000

const COMMENTS = [
  'Clear, and the demo worked.', 'Would have liked more time on the second half.',
  'The best explanation of this I have heard.', 'A bit fast for a first look.',
]

async function seedConference() {
  const { loadConfig } = await import('./config.js')
  const { listEvents } = await import('./events.js')
  const isBlock = (a) => a && typeof a === 'object' && !Array.isArray(a)
  const examplePath = fileURLToPath(new URL('../community.config.example.js', import.meta.url))
  const onExample = !(process.env.COMMUNITY_CONFIG_JSON || '').trim()
    && resolve(process.cwd(), process.env.COMMUNITY_CONFIG || '') === examplePath
  const mine = listEvents(await loadConfig()).find((e) => e.modules?.talkCheckin && (!onExample || isBlock(e.agenda)))
  if (!mine) return null
  let event = mine
  if (!onExample) {
    // Never the organiser's own agenda or speakers: their speakers' emails are real, and an agenda
    // with no sessions would leave the day with nothing to scan. A demo of somebody's config shows
    // the conference day on the example's agenda and its invented speakers.
    const example = (await import(pathToFileURL(examplePath).href)).default
    const agenda = example.events.find((e) => isBlock(e.agenda))?.agenda
    if (!agenda) return null
    event = { ...mine, agenda }
  }
  const slug = event.slug
  const { db } = await import('./db.js')
  const sql = db()
  const { syncAgendas, listAgenda } = await import('./agenda.js')
  const { record } = await import('./registrations.js')
  const { recordScans, hallCode } = await import('./talks.js')
  const { recordRatings, ratingTagsOf } = await import('./ratings.js')
  const { report } = await import('./missed.js')
  const { applyVolunteers } = await import('./volunteers.js')
  const { createLink, linkToken } = await import('./crew.js')
  const { passSig } = await import('./checkin.js')
  const { certificateUrl } = await import('./certificates/link.js')

  await syncAgendas([event])
  const { halls, sessions } = await listAgenda(slug)

  // 40 people: the door's registrations first, topped up with invented ones.
  const regs = await sql`select id, name, email, event_slug from registrations where event_slug = ${slug} order by id`
  for (const name of EXTRA_NAMES) {
    if (regs.length >= 40) break
    const handle = name.toLowerCase().replace(/[^a-z]+/g, '.')
    regs.push(await record({ email: `${handle}@example.org`, name, eventSlug: slug, payload: { organisation: ORGANISATIONS[regs.length % ORGANISATIONS.length] } }))
  }
  regs.length = Math.min(regs.length, 40)

  const ms = (v) => new Date(v).getTime()
  const talks = sessions.filter((s) => s.kind !== 'break')
  if (!talks.length) return null
  const now = Math.max(...talks.map((s) => ms(s.ends_at))) + 30 * MIN
  // Parallel sessions form a slot; a person picks one of the slot (or skips it).
  const slots = []
  for (const s of talks) {
    const slot = slots.find((x) => x[0] && ms(x[0].starts_at) < ms(s.ends_at) && ms(s.starts_at) < ms(x[0].ends_at))
    if (slot) slot.push(s)
    else slots.push([s])
  }
  const rand = lcg(2027)
  const attended = new Map() // registration id -> how many countable talks they went to
  let serial = 0
  for (const [i, reg] of regs.entries()) {
    const items = []
    const add = (s, action, at) => items.push({
      id: `demo-${reg.id}-${serial++}`, code: hallCode(slug, s.hall_key, action), at,
    })
    const mine = []
    for (const slot of slots) {
      if (rand() < 0.05) continue
      const s = slot[Math.floor(rand() * slot.length)]
      mine.push(s)
      const start = ms(s.starts_at)
      const end = ms(s.ends_at)
      // One in six arrives well before the doors open; one in six never checks out.
      const early = (i + mine.length) % 6 === 0
      add(s, 'in', start + (early ? -15 : Math.round(rand() * 8 - 3)) * MIN)
      if (rand() < 0.45) add(s, 'in', start + 12 * MIN) // scanned again after stepping out
      if ((i + mine.length) % 6 !== 1) add(s, 'out', end + Math.round(rand() * 5 - 2) * MIN)
    }
    attended.set(reg.id, mine.filter((s) => s.countable).length)
    await recordScans({ id: reg.id, event_slug: slug }, items, { via: 'pass', now })
  }

  // 60 ratings, by people who checked in to the talk, a minute or two after it ended.
  const tags = ratingTagsOf(event)
  const rows = await sql`
    select distinct t.registration_id as id, t.session_key as key from talk_scans t join sessions s on s.event_slug = t.event_slug and s.key = t.session_key
    where t.event_slug = ${slug} and t.action = 'in' and s.countable order by t.registration_id, t.session_key`
  // Round-robin over the people, so the 60 ratings come from as many of them as possible.
  const byPerson = new Map()
  for (const r of rows) byPerson.set(r.id, [...(byPerson.get(r.id) || []), r.key])
  const pairs = []
  for (let round = 0; pairs.length < rows.length; round++) {
    for (const [id, keys] of byPerson) if (keys[round]) pairs.push([{ id }, keys[round]])
  }
  const rated = new Map()
  for (const [n, [reg, key]] of pairs.slice(0, 60).entries()) {
    const s = sessions.find((x) => x.key === key)
    rated.set(String(reg.id), (rated.get(String(reg.id)) || 0) + 1)
    await recordRatings({ id: reg.id, event_slug: slug }, [{
      session_key: key, stars: [5, 4, 4, 3, 5, 4, 2][n % 7], tags: n % 3 ? [tags[n % tags.length]] : [],
      comment: n % 9 === 0 ? COMMENTS[(n / 9) % COMMENTS.length] : null, rated_at: ms(s.ends_at) + 2 * MIN,
    }], { tags, now })
  }

  // Three people who say the system missed their check-out.
  const unclosed = await sql`
    select distinct i.registration_id as id, i.session_key from talk_scans i
    where i.event_slug = ${slug} and i.action = 'in' and i.session_key is not null
      and not exists (select 1 from talk_scans o where o.event_slug = i.event_slug and o.registration_id = i.registration_id
                      and o.session_key = i.session_key and o.action = 'out')
    order by 1, 2 limit 3`
  for (const [n, u] of unclosed.entries()) {
    await report({ id: u.id, event_slug: slug }, [{ id: `demo-missed-${n + 1}-${u.id}`, session: u.session_key, action: 'out', note: 'The phone would not scan at the door.' }], { now })
  }

  // Two volunteers, one with a hall (which mints its crew link).
  const hall = halls[0].key
  await applyVolunteers(slug, [
    { row: 1, name: 'Wynne Tarrant', email: 'wynne.tarrant@example.org', role: 'Hall manager', hall },
    { row: 2, name: 'Ximena Dray', email: 'ximena.dray@example.org', role: 'Registration', hall: null },
  ], { source: 'csv' })

  const hallLink = await createLink({ eventSlug: slug, role: 'hall', scope: hall, label: 'Demo hall crew' })
  const controlLink = await createLink({ eventSlug: slug, role: 'control', scope: 'all', label: 'Demo control' })

  // The pass of the person with the most to show.
  // The demo pass belongs to someone who rated talks, so the day app has ratings to show.
  const score = (r) => (rated.get(String(r.id)) || 0) * 10 + (attended.get(r.id) || 0)
  const who = regs.reduce((best, r) => (score(r) > score(best) ? r : best), regs[0])
  // Leave the tour pass one talk it checked in to and has not rated, so a visitor can try rating:
  // its last rating moves to somebody else's unrated pair, which keeps the total at 60.
  const spare = pairs.slice(60).find(([r]) => String(r.id) !== String(who.id))
  const mineRated = await sql`select session_key from talk_ratings where event_slug = ${slug} and registration_id = ${who.id} order by session_key desc`
  const isRated = new Set(mineRated.map((r) => r.session_key))
  if ((byPerson.get(who.id) || []).every((k) => isRated.has(k)) && mineRated.length > 1 && spare) {
    await sql`delete from talk_ratings where event_slug = ${slug} and registration_id = ${who.id} and session_key = ${mineRated[0].session_key}`
    const [reg, key] = spare
    const s2 = sessions.find((x) => x.key === key)
    await recordRatings({ id: reg.id, event_slug: slug }, [{ session_key: key, stars: 4, tags: [], comment: null, rated_at: ms(s2.ends_at) + 2 * MIN }], { tags, now })
    isRated.delete(mineRated[0].session_key)
  }
  const toRate = (byPerson.get(who.id) || []).filter((k) => !isRated.has(k)).length
  const sig = passSig(who.id)
  return {
    event: slug,
    title: event.title,
    // True when the demo is not on the example config: the agenda is the example's own, not the user's.
    exampleAgenda: !onExample,
    pass: { id: who.id, name: who.name, token: `${who.id}.${sig}`, url: `/pass?r=${encodeURIComponent(who.id)}&s=${sig}` },
    // The same signed link a certificate email carries; null when the event has certificates off.
    certificate: mine.modules?.certificates && event.certificates?.kinds?.participation
      ? certificateUrl('', { event: slug, kind: 'participation', subject: `reg:${who.id}` })
      : null,
    toRate,
    day: `/day?r=${encodeURIComponent(who.id)}&s=${sig}`,
    hallCrew: `/crew?t=${linkToken(hallLink.id)}`,
    controlCrew: `/crew?t=${linkToken(controlLink.id)}`,
    posters: halls.map((h) => ({
      hall: h.key,
      name: h.name,
      in: `/day?h=${encodeURIComponent(hallCode(slug, h.key, 'in'))}`,
      out: `/day?h=${encodeURIComponent(hallCode(slug, h.key, 'out'))}`,
    })),
  }
}

/** Numbers for the demo landing page, so it describes itself rather than guessing. */
export async function demoSummary(sql) {
  const [[t], [p], [s], regs, ins] = await Promise.all([
    sql`select count(*)::int as n from teams`,
    sql`select count(*)::int as n from participants`,
    sql`select count(*)::int as n from scans`,
    sql`select event_slug, count(*)::int as n from registrations group by event_slug`,
    sql`select event_slug, count(*)::int as n from checkins group by event_slug`,
  ])
  const by = (rows) => Object.fromEntries(rows.map((r) => [r.event_slug, r.n]))
  return { teams: t.n, participants: p.n, scans: s.n, registered: by(regs), checkedIn: by(ins) }
}
