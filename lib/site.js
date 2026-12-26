// Many events, one site.
//
// A community's config lists every gathering it runs in `events[]` — the
// meetups, the conference, the hackathon — and this module reads that list as
// the public pages see it: the archive, the front page, a page per event.
// lib/events.js reads the same list for the operational side, strictly.
//
// WHY THIS IS LENIENT, LIKE content.js AND UNLIKE config.js. The same argument
// content.js makes, for the same reason: config.js fails at startup because a
// wrong scan kind surfaces at 3 AM as a refused badge, and the only safe moment
// to catch that is before anyone is queuing. An archive is prose with dates on
// it. A malformed entry for a webinar in 2023 must never stop the server
// booting on the morning of the event that is happening today — that trades a
// typo for an outage, in the direction nobody wants. So a bad event is dropped,
// reported through problems(), and the rest of the site carries on.

import { TYPES, resolveModules } from './features.js'

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const arr = (v) => (Array.isArray(v) ? v : [])
// A list of strings from either a list or a single one, because somebody with
// exactly one profile to link writes the string, not a list holding it. Blanks
// are dropped rather than kept as '', which in a sameAs would be a claim that
// this person is also the page at the empty URL.
const many = (v) => (Array.isArray(v) ? v : [v]).map(str).filter(Boolean)
const paras = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [str(v)].filter(Boolean))

// What a gathering IS, not what it was about. A community that experiments with
// format needs the axis to be data rather than a word in a title, because
// "which formats actually bring people back" is a question about this column.
// 'other' exists so an unrecognised format degrades to a valid event rather
// than dropping a real gathering over a vocabulary disagreement.
export const FORMATS = ['webinar', 'workshop', 'camp', 'jam', 'meetup', 'panel', 'other']

// Where a person has to be. Not decoration: for an event that has not happened
// yet this is the difference between somebody booking a train and somebody
// opening a link, and it is a field search engines read directly when they
// decide whether to show an event as an event.
//
// Never inferred from the presence of a venue. A hybrid event has a room AND a
// stream, and guessing 'offline' from an address would tell a remote attendee
// there is no way in.
export const ATTENDANCE = ['online', 'offline', 'mixed']

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// A calendar date, no clock and no zone. An event's date is the date it was
// held in the place it was held, and passing that through a timezone gains
// nothing and loses a day either side of midnight.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

// Reserved for the same reason content.js reserves its own list: React Router
// ranks a static segment above a dynamic one, so /events would win anyway — but
// an organiser whose event silently never appears has no way to find out why.
//
// Only words a slug could actually BE. sitemap.xml and robots.txt are served
// too, but a slug cannot contain a dot, so listing them here would be dead
// weight that reports the wrong reason when somebody trips over it.
export const RESERVED = [
  'api', 'assets', 'scan', 'ops', 'feedback', 'team', 'register', 'judge', 'demo',
  'events',
]

// A YouTube id is exactly eleven characters from a known alphabet. Worth
// checking because the failure is silent and late: a wrong id renders a player
// that says the video is unavailable, on a page that otherwise looks finished,
// and nobody notices until somebody clicks play.
const YT_ID = /^[A-Za-z0-9_-]{11}$/
// Accepts an id, or any of the URL shapes somebody will paste instead.
const YT_URL = /(?:youtube\.com\/(?:watch\?v=|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/

export function youtubeId(v) {
  const s = str(v)
  if (!s) return null
  if (YT_ID.test(s)) return s
  return s.match(YT_URL)?.[1] ?? null
}

const problems = []

function speaker(raw, at) {
  // A bare string is a name, because that is what somebody types first.
  if (typeof raw === 'string') return str(raw) ? { name: str(raw), url: null, role: null, sameAs: [] } : null
  const name = str(raw?.name)
  if (!name) {
    problems.push(`${at}: a speaker needs a name — dropped`)
    return null
  }
  // Linking a speaker's own profile is the convention organisers already
  // follow, and it is the credit that makes a page worth being named on.
  //
  // `url` is the person's OWN site; `sameAs` is every OTHER page that refers to
  // the same person. The distinction is not pedantry. sameAs is an assertion
  // that two URLs are the same entity, so listing a personal site in both says
  // nothing twice, and listing an employer in a person's sameAs says something
  // false about who they are.
  return {
    name,
    url: str(raw?.url) ?? str(raw?.linkedin),
    role: str(raw?.role),
    sameAs: many(raw?.sameAs),
  }
}

function runningOrder(block, eventStart) {
  if (!block || typeof block !== 'object') return []
  const halls = arr(block.halls)
  const names = new Map(halls.map((h) => [h?.key, str(h?.name)]))
  return arr(block.sessions)
    .filter((x) => x && str(x.title) && str(x.start))
    .map((x) => ({ date: str(x.date) ?? eventStart, x }))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.x.start).localeCompare(String(b.x.start)))
    .map(({ x }) => ({
      at: str(x.end) ? `${x.start} – ${x.end}` : x.start,
      title: x.title,
      detail: halls.length > 1 ? names.get(x.hall) : null,
    }))
}

function event(raw, index) {
  const at = `events[${index}]`
  const slug = str(raw?.slug)?.toLowerCase()
  const title = str(raw?.title)

  if (!slug || !SLUG.test(slug)) {
    problems.push(`${at}.slug: expected lowercase words joined by hyphens, got ${JSON.stringify(raw?.slug)} — event dropped`)
    return null
  }
  if (RESERVED.includes(slug)) {
    problems.push(`${at}.slug: "${slug}" is used by the platform itself — event dropped. Pick another word.`)
    return null
  }
  if (!title) {
    problems.push(`${at}.title: every event needs a name — event "${slug}" dropped`)
    return null
  }

  // The date is the one field an archive cannot do without: it is the sort key,
  // it decides past from upcoming, and it is what a search engine is told the
  // event happened on. An undated event is not a lenient case — there is
  // nowhere to put it — so this is the one drop that is about meaning rather
  // than shape.
  const start = str(raw?.start)
  if (!start || !ISO_DATE.test(start) || Number.isNaN(Date.parse(start))) {
    problems.push(`${at}.start: expected a date like "2025-11-30", got ${JSON.stringify(raw?.start)} — event "${slug}" dropped`)
    return null
  }
  let end = str(raw?.end)
  if (end && (!ISO_DATE.test(end) || Number.isNaN(Date.parse(end)))) {
    problems.push(`${at}.end: expected a date like "2025-11-30", got ${JSON.stringify(raw.end)} — ignored`)
    end = null
  }
  if (end && Date.parse(end) < Date.parse(start)) {
    problems.push(`${at}.end: ${end} is before start ${start} — ignored`)
    end = null
  }

  let format = str(raw?.format)?.toLowerCase() ?? 'other'
  if (!FORMATS.includes(format)) {
    // Reported, not dropped. Losing a real gathering because somebody wrote
    // "unconference" would be a worse outcome than filing it under 'other'.
    problems.push(`${at}.format: ${JSON.stringify(raw.format)} is not one of ${FORMATS.join(', ')} — filed as "other"`)
    format = 'other'
  }

  let attendance = str(raw?.attendance)?.toLowerCase() ?? null
  if (attendance && !ATTENDANCE.includes(attendance)) {
    problems.push(`${at}.attendance: expected one of ${ATTENDANCE.join(', ')}, got ${JSON.stringify(raw.attendance)} — ignored`)
    attendance = null
  }

  // The running order. Same shape as a content.js 'schedule' page, because it
  // is the same thing: times with things happening at them. Reused rather than
  // reinvented so an organiser who has written one has written both.
  //
  // `at` is whatever the organiser wrote — "10:00 AM" for an event with a
  // start time, "00:15" for one still counted in offsets from the door. Not
  // parsed, because parsing it would mean rejecting the half that has no
  // clock time yet, and an agenda in offsets is still an agenda.
  //
  // An OBJECT is the conference-day agenda ({ halls, sessions }, lib/agenda.js),
  // and the running order is derived from its sessions: by date then start,
  // breaks included as in a printed programme, the hall named in `detail` when
  // there is more than one. Only the config's sessions are here. Sessions
  // imported later (CSV, Sessionize) live in the database and are not on this
  // page.
  const agenda = (Array.isArray(raw?.agenda) ? arr(raw.agenda) : runningOrder(raw?.agenda, start))
    .map((sl) => ({ at: str(sl?.at), title: str(sl?.title), detail: str(sl?.detail) }))
    .filter((sl) => sl.title)

  const recording = raw?.recording ? youtubeId(raw.recording.youtubeId ?? raw.recording) : null
  if (raw?.recording && !recording) {
    problems.push(`${at}.recording: not a YouTube id or URL — ignored, the rest of the event is fine`)
  }

  // WHAT IT COSTS, AND "WE DO NOT KNOW" IS NOT "FREE".
  //
  // A number, so 0 can mean free and mean it. Parsed with `!= null` rather
  // than a truthiness test everywhere it is read, because 0 is falsy and the
  // obvious version of every one of those lines silently drops exactly the
  // case the field was added for.
  //
  // Absent stays absent. Defaulting to free would publish a fact nobody
  // stated — to a page, and worse to a search engine, which will repeat it.
  let price = null
  if (raw?.price != null && raw.price !== '') {
    const n = Number(raw.price)
    if (Number.isFinite(n) && n >= 0) price = n
    else problems.push(`${at}.price: expected a number of currency units, got ${JSON.stringify(raw.price)} — ignored`)
  }

  // What KIND of gathering, as the operational side reads it: a preset of
  // features, not a word on the page. `format` above is the prose one.
  const type = TYPES.includes(raw?.type) ? raw.type : 'meetup'
  // Whether the page takes sign-ups itself. Switched off (a paid event that
  // imports its buyers, or registration closed) the page offers no free form
  // and the POST behind it answers 404. A modules block that does not resolve
  // fails closed: no form, and a problem saying why.
  let registration = false
  let checkin = false
  let talkCheckin = false
  try {
    const modules = resolveModules(type, raw?.modules)
    registration = Boolean(modules.registration)
    // Whether a door pass means anything: with check-in off there is no door
    // to scan it at, so the confirmation carries none.
    checkin = Boolean(modules.checkin)
    // Whether the pass leads on to the day app (talk check-in and ratings).
    talkCheckin = Boolean(modules.talkCheckin)
  } catch (e) {
    problems.push(`${at}.modules: ${e.message} — registration is off until fixed`)
  }

  return {
    slug, title, type, start, end, format,
    // One line, for a listing and for the meta description. Falls back to the
    // opening of the write-up, then the opening of the invitation — in that
    // order, because what happened beats what was promised.
    summary: str(raw?.summary),
    venue: str(raw?.venue),
    city: str(raw?.city),
    speakers: arr(raw?.speakers).map((s, i) => speaker(s, `${at}.speakers[${i}]`)).filter(Boolean),
    attendance,
    agenda,
    // A clock time, as written. Kept separate from `start` so a date stays a
    // date: the archive sorts and compares on `start`, and a time zone has no
    // business anywhere near that.
    time: str(raw?.time),
    recording,
    price,
    // The poster. A path or an absolute URL, unvalidated beyond being a
    // non-empty string: it is somebody's file and this module has no way to
    // know whether it resolves. It becomes og:image, which matters more than
    // it sounds — this platform already asks for a `summary_large_image` card
    // and, until there was a field to fill, every shared link rendered as a
    // large empty box with a title under it.
    poster: str(raw?.poster),
    // The invitation: what the page said before anyone turned up.
    before: paras(raw?.before),
    // The residue: what happened, what was argued, what held up. This is the
    // half that gets linked to, and the half that does not exist by default —
    // which is why it is a first-class field rather than more `before`. An
    // archive that cannot tell the two apart cannot report on the gap, and the
    // gap is the thing worth reporting on.
    after: paras(raw?.after),
    registrationUrl: str(raw?.registrationUrl),
    registration,
    checkin,
    talkCheckin,
    // Where the photos are, once there are some.
    album: str(raw?.album),
  }
}

/**
 * The site, from a whole config object. Never throws.
 *
 * @param {object} config
 * @param {string} [today] ISO date treated as now, for deciding past from
 *   upcoming. Injected rather than read from the clock so a test can sit on
 *   either side of an event without waiting for time to pass.
 * @returns {{site: object, events: object[], problems: string[]}}
 */
export function readSite(config, today = new Date().toISOString().slice(0, 10)) {
  problems.length = 0
  const raw = arr(config?.events)
  const seen = new Set()
  const events = []

  for (const [i, e] of raw.entries()) {
    const built = event(e, i)
    if (!built) continue
    if (seen.has(built.slug)) {
      problems.push(`events[${i}].slug: "${built.slug}" appears twice — the second was dropped`)
      continue
    }
    seen.add(built.slug)
    // An event is past once its LAST day is over, not its first. A two-day camp
    // is still happening on the Sunday, and telling a participant standing in
    // the room that it already finished is worse than any rounding.
    const over = (built.end ?? built.start) < today
    events.push({ ...built, past: over, upcoming: !over })
  }

  // Newest first. An archive is read from the top by people checking whether
  // this is still alive, and "when did they last meet" is the question a
  // reverse-chronological list answers without being asked.
  events.sort((a, b) => b.start.localeCompare(a.start) || a.slug.localeCompare(b.slug))

  const s = config?.site ?? {}
  return {
    site: {
      name: str(s.name),
      tagline: str(s.tagline),
      description: str(s.description),
      // One canonical host, stated once. Everything that has to name the site
      // absolutely — canonical tags, sitemap, structured data, the URL in an
      // email — reads it from here, so there is one place to be wrong instead
      // of nine.
      url: str(s.url)?.replace(/\/+$/, ''),
      city: str(s.city),
      subscribeUrl: str(s.subscribeUrl),
      // The people who run this, which is a different fact from who spoke at it.
      //
      // Worth stating because a community is not an anonymous brand: it is some
      // named people who keep booking the room. Normalised through the same
      // reader as a speaker, so an organiser is a name, optionally their own
      // site, what they do here, and the other pages that are also them.
      organisers: arr(s.organisers).map((o, i) => speaker(o, `site.organisers[${i}]`)).filter(Boolean),
      // ISO 4217, and an event's price is not published without it. A bare
      // number is not a price: "650" is a different fact in rupees, dollars and
      // yen, and structured data has nowhere to put an amount with no unit —
      // so a price configured without a currency is reported and dropped
      // rather than guessed at.
      currency: /^[A-Za-z]{3}$/.test(String(s.currency || '')) ? s.currency.trim().toUpperCase() : null,
      // The date this deployment's own mail path went live, "2026-08-29".
      //
      // Only meaningful for a community that migrated: rows older than this
      // came from whatever ran the events before and never had a confirmation
      // to send, so asking "was this person told?" about them produces a wall
      // of false failures. Unset means no cutoff, which is right for a
      // deployment that has sent every message it ever owed.
      mailLiveFrom: ISO_DATE.test(String(s.mailLiveFrom || '')) ? s.mailLiveFrom.trim() : null,
      // Which calendar day a page view is filed under. "+05:30", "-08:00".
      // Written out rather than derived from `timezone`, because turning
      // "Asia/Kolkata" into a number is a daylight-saving question and this is
      // not one. Absent, the counter files by UTC — an hour out for most of the
      // world, which is better than not counting.
      utcOffset: /^[+-]\d{2}:\d{2}$/.test(String(s.utcOffset || '')) ? s.utcOffset.trim() : null,
      // The providers the registration form measures a typo against. Absent
      // means the built-in list, which is one community's demographics and the
      // wrong default for a cohort somewhere else. Lenient like everything
      // here: anything that is not a list of strings is ignored rather than
      // fatal, because a malformed field must not stop the site booting.
      emailDomains: arr(s.emailDomains).filter((d) => str(d)).map((d) => d.trim().toLowerCase()),
    },
    events,
    problems: [...problems],
  }
}

/** Slug, name and date only. What a listing needs without shipping every page. */
export const indexOf = (events) =>
  events.map(({ slug, title, start, end, format, past, summary, recording }) =>
    ({ slug, title, start, end, format, past, summary, recording }))

/** The next thing happening, or null. The one an arriving visitor came for. */
export const nextUp = (events) =>
  [...events].filter((e) => e.upcoming).sort((a, b) => a.start.localeCompare(b.start))[0] ?? null

/**
 * How much of the archive has an "after" written.
 *
 * Exists because the number is the point. A community's default is to publish
 * the invitation and never the residue, and the only way that changes is if
 * the gap is visible to the people who could close it. Reported, not enforced.
 */
export const coverage = (events) => {
  const past = events.filter((e) => e.past)
  const written = past.filter((e) => e.after.length)
  return {
    past: past.length,
    written: written.length,
    recorded: past.filter((e) => e.recording).length,
    // The useful list: it happened and nobody has written it. Newest first,
    // inherited from the sort — which is the right priority, because the
    // gathering you can still remember is the one you can still write about.
    unwritten: past.filter((e) => !e.after.length)
      .map(({ slug, title, start, recording }) => ({ slug, title, start, recording })),
  }
}
