// A whole event, in memory, so the platform can be tried without a database.
//
// WHY THIS EXISTS. "Designs proven at a 1,031-registration event, implementation
// has run zero events" is an honest thing to put in a README and a hard thing to
// evaluate. Anyone deciding whether to run their event on this has to provision
// Postgres, set six environment variables and seed a roster before they can see
// a single screen. Most people will not, and the ones who do deserve to find out
// in a minute rather than an afternoon.
//
// So: DEMO_MODE=1 and everything works. Registration through judging, the ops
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
import { _setDbForTests } from './db.js'

// The admin token is the one credential the environment supplies. Station
// tokens and judge codes are MINTED BY THE PLATFORM — mint() and addJudge()
// generate their own and hand them back, and passing our own in was the first
// thing this got wrong. The demo publishes what it was given rather than what
// it hoped for, which is also a more honest demonstration.
export const DEMO_ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'demo-admin-do-not-reuse'

/**
 * neon speaks tagged templates; PGlite speaks (text, params).
 *
 * A parameterless statement may be several statements — `query` runs one and
 * `exec` runs a batch — and getting that wrong reports a syntax error rather
 * than "you sent me two statements".
 */
function adapter(pg) {
  return async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) {
      const rs = await pg.exec(text)
      return rs[rs.length - 1]?.rows ?? []
    }
    return (await pg.query(text, vals)).rows
  }
}

const TEAMS = [
  ['DEMO-01', 'Kaveri Collective', 'health', 'A wearable that tells a diabetic when a foot ulcer is forming, from temperature alone.'],
  ['DEMO-02', 'Signal & Noise', 'cities', 'Bus bunching on one corridor, measured from the operator\'s own GPS feed.'],
  ['DEMO-03', 'Field Notes', 'hunger', 'A price board for a village market, spoken rather than typed.'],
  ['DEMO-04', 'Paper Trail', 'institutions', 'Which grant applications have sat untouched longest, and why.'],
  ['DEMO-05', 'Second Opinion', 'health', 'Triage questions a health worker can ask when the doctor is three hours away.'],
  ['DEMO-06', 'Low Tide', 'cities', 'Where a flood warning should be sent first, from drain-level sensors.'],
]

const NAMES = [
  'Anitha R', 'Bharath S', 'Chithra M', 'Dinesh K', 'Eswari P', 'Farhan A',
  'Gayathri N', 'Harish V', 'Ishwarya T', 'Jagan M', 'Kavya S', 'Lokesh B',
  'Meena R', 'Naveen J', 'Oviya K', 'Prakash D', 'Ramya S', 'Sathish N',
  'Tamilarasi V', 'Uday R', 'Vaishnavi M', 'Yuvan S', 'Zara N', 'Arjun P',
]

const COLLEGES = [
  'Coimbatore Institute of Technology', 'PSG College of Technology',
  'Kumaraguru College of Technology', 'Sri Krishna College of Engineering',
]

let started = null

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
    return { sql, pg, credentials }
  })()
  return started
}

async function seed(sql) {
  const teams = await import('./teams.js')
  const stations = await import('./stations.js')
  const judging = await import('./judging.js')
  const proposals = await import('./proposals.js')

  let n = 0
  const made = []
  for (const [, name, track, solution] of TEAMS) {
    // create() assigns the code itself; taking the one it returns is the only
    // way to refer to the team afterwards.
    const t = await teams.create({ name, track })
    made.push(t)
    for (let i = 0; i < 4; i++) {
      const person = NAMES[n % NAMES.length]
      await sql`
        insert into participants (code, email, name, team_id, attributes)
        values (${`DEMO-P${String(n + 1).padStart(3, '0')}`}, ${`demo${n + 1}@example.org`},
                ${person}, ${t.id},
                ${JSON.stringify({ institution: COLLEGES[n % COLLEGES.length] })}::jsonb)`
      n++
    }
    await proposals.submit(t.code, {
      problem: solution, target_users: 'Named in the proposal', solution,
    })
    await sql`update teams set status = 'validated' where id = ${t.id}`
  }

  // A station token is not the admin token, and the demo should show that: this
  // one records a scan and can do nothing else.
  const checkin = await stations.mint('Check-in', ['checkin'])
  const lunch = await stations.mint('Lunch — Day 1', ['lunch_d1'])

  // A weekend that already happened, so the ops screen has something to say.
  // The gaps are deliberate: a screen where every number is 100% teaches nobody
  // how to read it.
  const people = await sql`select code from participants order by code`
  const arrived = people.slice(0, Math.ceil(people.length * 0.75))
  for (const p of arrived) {
    await sql`insert into scans (participant_code, kind, station, scanned_at)
              values (${p.code}, 'checkin', ${checkin.name}, now() - interval '9 hours')`
  }
  for (const p of arrived.slice(0, Math.ceil(arrived.length * 0.8))) {
    await sql`insert into scans (participant_code, kind, station, scanned_at)
              values (${p.code}, 'lunch_d1', ${lunch.name}, now() - interval '4 hours')`
  }

  // Judging part-done. A leaderboard mid-round is more informative than a
  // finished one: it shows coverage, which is the thing panels get wrong.
  const judge = await judging.addJudge('Demo Judge', { email: 'judge@example.org' })
  const dims = ['impact', 'progress', 'technical', 'deployability', 'collaboration']
  for (const [i, t] of made.slice(0, 4).entries()) {
    await judging.submitScore(judge, {
      teamCode: t.code,
      round: 'expo',
      values: Object.fromEntries(dims.map((d, j) => [d, 3 + ((i + j) % 3)])),
      notes: 'Demo scorecard — invented, for illustration.',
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
    await fb.submit(p.code, { ratings, answers })
  }

  return {
    admin: DEMO_ADMIN_TOKEN,
    station: { name: checkin.name, token: checkin.token },
    lunch: { name: lunch.name, token: lunch.token },
    judge: { name: judge.name, code: judge.token },
  }
}

/** Numbers for the demo landing page, so it describes itself rather than guessing. */
export async function demoSummary(sql) {
  const [[t], [p], [s]] = await Promise.all([
    sql`select count(*)::int as n from teams`,
    sql`select count(*)::int as n from participants`,
    sql`select count(*)::int as n from scans`,
  ])
  return { teams: t.n, participants: p.n, scans: s.n }
}
