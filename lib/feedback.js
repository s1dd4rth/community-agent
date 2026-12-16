// Post-event feedback.
//
// AUTHENTICATED BY A SIGNED LINK, NOT A LOGIN. The same HMAC that signs badges
// signs a feedback URL, so an email link works with no password and cannot be
// filled in on somebody else's behalf. Asking several hundred people to sign in
// to answer five questions is how you get a forty-response sample and conclude
// the wrong things from it.
//
// NOTHING IS REQUIRED. A form that demands answers is a form people abandon at
// question three, and a partial answer is worth more than none. Validation here
// drops what it cannot use and keeps the rest, rather than refusing the lot.
//
// ASK ONLY WHAT YOU WOULD ACT ON. The rating rows come from config, and the
// default set is deliberately operational — check-in, wifi, food, venue,
// mentors, judging. There is no point asking about anything you would ignore,
// and every extra question costs you responses on the ones that matter.
import { db } from './db.js'
import { loadConfig } from './config.js'
import { sign, verify } from './badges.js'
import { signedUrlsFor } from './links.js'
import { requireEventSlug } from './events.js'

export const linkFor = (site, code) =>
  `${site.replace(/\/$/, '')}/feedback?c=${encodeURIComponent(code)}&s=${sign(code)}`

export const checkLink = (code, sig) => verify(code, sig)

/**
 * Links for a whole list, checked against the live service first.
 *
 * Use this rather than mapping linkFor yourself. Generating one link is cheap
 * to get wrong and impossible to notice; generating several hundred is how you
 * find out from the recipients. The pre-flight asks the server that will do the
 * verifying whether it agrees with this process, and refuses to hand back a
 * single link if it does not — so the mistake costs one error message instead
 * of an apology to everybody.
 *
 * @param {string}   site
 * @param {string[]} codes
 * @param {object}   [opts]  passed through to preflightSigning
 */
export const linksFor = (site, codes, opts = {}) =>
  signedUrlsFor({ site, codes, build: linkFor, verifyPath: '/api/feedback', ...opts })

export async function questions() {
  const config = await loadConfig()
  return config.feedback || {
    ratings: [
      ['checkin', 'Check-in and badges'],
      ['wifi', 'Wi-Fi'],
      ['food', 'Food'],
      ['venue', 'The venue — rooms, power, space'],
      ['mentors', 'Mentors'],
      ['judging', 'Judging'],
    ],
    open: [
      ['useful', 'What was the most useful thing?'],
      // The one that earns its place. Vague praise changes nothing, so the
      // prompt says so out loud.
      ['friction', 'What got in your way? Be blunt — this is the half we act on.'],
      ['anything', 'Anything else, including things we should stop doing.'],
    ],
  }
}

export async function submit(subjectKey, { role = 'participant', ratings = {}, answers = {}, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const q = await questions()
  const validRating = new Set(q.ratings.map(([id]) => id))
  const validAnswer = new Set(q.open.map(([id]) => id))

  const cleanRatings = {}
  for (const [k, v] of Object.entries(ratings)) {
    const n = Number(v)
    // Drop what cannot be used, keep the rest. Refusing the whole submission
    // because one field is odd loses the four answers that were fine.
    if (validRating.has(k) && Number.isInteger(n) && n >= 1 && n <= 5) cleanRatings[k] = n
  }
  const cleanAnswers = {}
  for (const [k, v] of Object.entries(answers)) {
    if (validAnswer.has(k)) cleanAnswers[k] = String(v ?? '').trim().slice(0, 2000)
  }
  await sql`
    insert into feedback (event_slug, subject_key, role, ratings, answers)
    values (${eventSlug}, ${subjectKey}, ${role}, ${JSON.stringify(cleanRatings)}, ${JSON.stringify(cleanAnswers)})
    on conflict (event_slug, subject_key) do update set
      ratings = excluded.ratings, answers = excluded.answers,
      role = excluded.role, at = now()`
  return { ok: true }
}

/**
 * What the answers say.
 *
 * Reports the response RATE alongside every average, because an average over
 * eleven per cent of the room is an anecdote wearing a number's clothes — and
 * post-event feedback is exactly where that mistake gets made and then quoted
 * in a report for a year.
 */
export async function summary({ population, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const rows = await sql`select role, ratings, answers, at from feedback where event_slug = ${eventSlug}`
  const q = await questions()

  const ratings = q.ratings.map(([id, label]) => {
    const vals = rows.map((r) => r.ratings?.[id]).filter((v) => typeof v === 'number')
    const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null
    return {
      id, label,
      answered: vals.length,
      mean: mean === null ? null : Number(mean.toFixed(2)),
      // The distribution matters more than the mean: a 3.0 made of 1s and 5s is
      // a different event from a 3.0 made of 3s, and only one of them has a
      // problem to find.
      spread: [1, 2, 3, 4, 5].map((n) => vals.filter((v) => v === n).length),
    }
  })

  const open = q.open.map(([id, label]) => ({
    id, label,
    responses: rows.map((r) => r.answers?.[id]).filter((t) => t && t.trim().length > 2),
  }))

  return {
    responses: rows.length,
    population: population ?? null,
    responseRate: population ? Number(((rows.length / population) * 100).toFixed(1)) : null,
    ratings,
    open,
  }
}
