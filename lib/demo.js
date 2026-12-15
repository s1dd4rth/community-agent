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
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

    const credentials = await seed(sql)
    credentials.desks = await seedDoors(sql, credentials.event)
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
  const people = await sql`select code from participants order by code`
  const arrived = people.slice(0, Math.ceil(people.length * 0.75))
  for (const p of arrived) {
    await sql`insert into scans (event_slug, participant_code, kind, station, scanned_at)
              values (${eventSlug}, ${p.code}, 'checkin', ${checkin.name}, now() - interval '9 hours')`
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
  for (const p of people) await recordSend('feedback', p.code, `demo-${p.code}`)

  // Some feedback, so the summary screen has something to say.
  //
  // questions() returns an OBJECT — { ratings: [[id,label]…], open: [[id,label]…] }
  // — and the first version of this checked `qs.length`, which is undefined on
  // an object, so the loop never ran and the demo seeded no feedback at all. A
  // .catch() around the submit hid it. Both are gone.
  const fb = await import('./feedback.js')
  const qs = await fb.questions()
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
