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
import { sign, verify, signScoped, verifyScoped } from './badges.js'
import { signedUrlsFor } from './links.js'
import { requireEventSlug, listEvents } from './events.js'

// A feedback subject is `reg:<id>` (the attendee's pass, for every event type)
// or, for a hackathon, a participant code. The pass form is signed with the
// scope 'feedback' so a pass link, a badge and a feedback link cannot stand in
// for one another; the code form keeps the plain signature it always had, so
// links already sent still open.
export const isPassSubject = (subject) => /^reg:\d+$/.test(String(subject))

/** `<site>/feedback?k=<subject>&s=<signature>` for a pass subject. */
export const feedbackUrl = (site, subject) =>
  `${site.replace(/\/$/, '')}/feedback?k=${encodeURIComponent(subject)}&s=${signScoped('feedback', subject)}`

/** The link for a subject: the pass form for `reg:<id>`, the old `?c=` form for a participant code. */
export const linkFor = (site, subject) => isPassSubject(subject)
  ? feedbackUrl(site, subject)
  : `${site.replace(/\/$/, '')}/feedback?c=${encodeURIComponent(subject)}&s=${sign(subject)}`

export const checkLink = (subject, sig) => isPassSubject(subject)
  ? verifyScoped('feedback', subject, sig)
  : verify(subject, sig)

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

// The questions the config does not override. Mentors follow teams and judging
// follows the judging module: an event asked about either, with none, is asked
// about nothing.
const ASKED_WHEN = { mentors: (m) => m.teams, judging: (m) => m.judging }
const DEFAULTS = {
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

const eventOf = (config, eventSlug) => (eventSlug ? listEvents(config).find((e) => e.slug === eventSlug) : undefined)

/**
 * The questions one event asks: its own `feedback.questions` when set, else the
 * community's `feedback` block, else the defaults — with the hackathon-only
 * ones left out unless the event has teams. With no event named, everything.
 */
export async function questions(eventSlug) {
  const config = await loadConfig()
  const event = eventOf(config, eventSlug)
  const own = event?.feedback?.questions
  if (own) return { ratings: own.ratings || [], open: own.open || [] }
  if (config.feedback) return { ratings: config.feedback.ratings || [], open: config.feedback.open || [] }
  if (event) {
    return { ratings: DEFAULTS.ratings.filter(([id]) => ASKED_WHEN[id]?.(event.modules) ?? true), open: DEFAULTS.open }
  }
  return DEFAULTS
}

export async function submit(subjectKey, { role = 'participant', ratings = {}, answers = {}, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const q = await questions(eventSlug)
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
 * The ledger kinds that are this event's feedback sends: `feedback:<event>` and
 * `feedback:<event>:<template>`. The slug is escaped, so `_` in one slug does
 * not match another event's rows. Use as `kind = exact or kind like pattern escape '\\'`.
 */
export const feedbackKinds = (slug) => ({
  exact: `feedback:${slug}`,
  pattern: `feedback:${String(slug).replace(/[\\%_]/g, '\\$&')}:%`,
})

/**
 * What the answers say.
 *
 * Reports the response RATE alongside every average, because an average over
 * eleven per cent of the room is an anecdote wearing a number's clothes — and
 * post-event feedback is exactly where that mistake gets made and then quoted
 * in a report for a year.
 *
 * Two denominators, each from its own table and each in its own unit:
 * `invited` is the ADDRESSES that a provider accepted a feedback invitation for
 * (mail_sends, kinds feedback:<event>...), and `checkedIn` is the PASSES
 * (confirmed registrations) checked in at the door, or null when this event has
 * check-in off — "not counted", which is not the same as zero. A buyer with two
 * passes is one invited address and two checked-in passes, so each figure
 * keeps to its own unit:
 *   respondingInvited  invited addresses that answered, of `invited`
 *   doorResponses      checked-in passes that answered, of `checkedIn`
 *   codeResponses      answers filed under a hackathon participant code; they
 *                      have no denominator of their own (the invitation is
 *                      counted in `invited`), so they are said, not divided.
 * `responses` is every answer, the numerator of neither rate. A response from
 * a registration that is not confirmed is left out, as it is from every other
 * count. The report (lib/report.js) reads these same figures.
 */
export async function summary({ population, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const config = await loadConfig()
  const event = eventOf(config, eventSlug)
  // A response is a pass (reg:<id>) or a participant code; either resolves to a
  // person's address, and to the registration whose door check-in it counts as.
  // `participants` exists only where some event has teams, and `checkins` only
  // where some event has check-in, so each is read only when it is there (and
  // check-in only when THIS event has it) and joined here, not in the query.
  const rows = await sql`
    select f.role, f.ratings, f.answers, f.at, f.subject_key,
           lower(r.email) as email, r.id as registration_id
    from feedback f
    left join registrations r on f.subject_key = 'reg:' || r.id::text and r.event_slug = f.event_slug
    where f.event_slug = ${eventSlug} and (f.subject_key not like 'reg:%' or r.status = 'confirmed')`
  const [{ t: participantsTable }] = await sql`select to_regclass('participants')::text as t`
  if (participantsTable) {
    const people = new Map((await sql`
      select upper(code) as code, lower(email) as email, registration_id from participants
      where event_slug = ${eventSlug}`).map((p) => [p.code, p]))
    for (const r of rows) {
      if (isPassSubject(r.subject_key)) continue
      const p = people.get(String(r.subject_key).toUpperCase())
      if (p) { r.email = p.email; r.registration_id = p.registration_id }
    }
  }
  let doorIds = null
  if (event?.modules.checkin) {
    const [{ t: checkinsTable }] = await sql`select to_regclass('checkins')::text as t`
    if (checkinsTable) {
      doorIds = new Set((await sql`select registration_id from checkins where event_slug = ${eventSlug}`).map((c) => String(c.registration_id)))
    }
  }
  for (const r of rows) r.door = doorIds !== null && r.registration_id != null && doorIds.has(String(r.registration_id))
  const q = await questions(eventSlug)

  const kinds = feedbackKinds(eventSlug)
  const invitedRows = await sql`
    select distinct lower(recipient_key) as k from mail_sends
    where (kind = ${kinds.exact} or kind like ${kinds.pattern} escape '\\') and provider_id is not null`
  const invitedSet = new Set(invitedRows.map((r) => r.k))
  const invited = invitedSet.size
  let checkedIn = null
  if (event?.modules.checkin) {
    const [c] = await sql`
      select count(distinct r.id)::int as n from checkins c
      join registrations r on r.id = c.registration_id
      where c.event_slug = ${eventSlug} and r.event_slug = ${eventSlug} and r.status = 'confirmed'`
    checkedIn = c.n
  }
  // The ledger's key is the address, or for a hackathon's participants the code
  // they were mailed under; a response counts once under whichever invited it.
  const invitedKey = (r) => {
    if (r.email && invitedSet.has(r.email)) return r.email
    const code = isPassSubject(r.subject_key) ? null : String(r.subject_key).toLowerCase()
    return code && invitedSet.has(code) ? code : null
  }
  const respondingInvited = new Set(rows.map(invitedKey).filter(Boolean)).size
  const doorResponses = checkedIn === null ? null : rows.filter((r) => r.door).length
  const codeResponses = rows.filter((r) => !isPassSubject(r.subject_key)).length
  const asked = population ?? (invited || null)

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
    invited,
    checkedIn,
    respondingInvited,
    doorResponses,
    codeResponses,
    questions: q,
    population: asked,
    responseRate: asked ? Number(((respondingInvited / asked) * 100).toFixed(1)) : null,
    ratings,
    open,
  }
}
