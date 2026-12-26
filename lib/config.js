// Loads and validates community.config.js.
//
// Validation is strict and fails at startup, not at the moment a handler
// reaches for a missing field. The alternative — a config typo surfacing as
// `undefined` in an email subject line at 3 AM on event day — is exactly the
// class of failure this platform exists to prevent.
//
// Every error names the path that is wrong and what was expected, because the
// person hitting it is setting up their first event and has no mental model of
// the schema yet.
//
// ONE COMMUNITY, MANY EVENTS. Config-wide: `site`, `mail`, `timezone`, and the
// shared prose blocks (`content`, `feedback`, `teams`). Everything that belongs
// to one gathering — its dates, its modules, and a hackathon's tracks, rubric,
// awards, scan kinds, milestones and coach — lives in that event's entry in
// `events[]`, and is checked there with paths like `events[2].rubric`.

import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { resolveModules, TYPES } from './features.js'
import { RESERVED } from './site.js'
import { checkAgenda } from './agenda.js'
import { checkCertificates } from './certificates/rules.js'

const errors = []
const fail = (path, expected, got) =>
  errors.push(`  ${path}: expected ${expected}${got === undefined ? ' (missing)' : `, got ${JSON.stringify(got)}`}`)

const isStr = (v) => typeof v === 'string' && v.trim().length > 0
const isArr = (v) => Array.isArray(v) && v.length > 0
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// A calendar date, the shape the public pages read too: an event's date is the
// date it was held in the place it was held.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const isDate = (v) => isStr(v) && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v))

function checkEvent(e, at, seen) {
  // The slug is the event's address on the site, its key in every table and the
  // `?event=` a request names it by — so it is checked here, strictly, rather
  // than left to the lenient reader of the public pages to drop.
  if (!isStr(e.slug) || !SLUG.test(e.slug)) {
    fail(`${at}.slug`, 'lowercase words joined by hyphens, like "build-for-good-27"', e.slug)
  } else if (RESERVED.includes(e.slug)) {
    fail(`${at}.slug`, `a word the platform does not use itself (not ${RESERVED.join(', ')})`, e.slug)
  } else if (seen.has(e.slug)) {
    fail(`${at}.slug`, 'a slug no other event has', e.slug)
  } else {
    seen.add(e.slug)
  }
  if (e.type !== undefined && !TYPES.includes(e.type)) {
    fail(`${at}.type`, `one of ${TYPES.join(' | ')}, or omit it for a meetup`, e.type)
  }
  if (!isStr(e.title)) fail(`${at}.title`, 'the name shown to people', e.title)
  if (!isDate(e.start)) fail(`${at}.start`, 'an ISO date like "2027-03-06"', e.start)
  if (e.end !== undefined && !isDate(e.end)) fail(`${at}.end`, 'an ISO date like "2027-03-07", or omit it', e.end)
  if (isDate(e.start) && isDate(e.end) && Date.parse(e.end) < Date.parse(e.start)) {
    fail(`${at}.end`, `a date on or after ${at}.start`, e.end)
  }
  if (e.timezone !== undefined && !isStr(e.timezone)) {
    fail(`${at}.timezone`, 'an IANA timezone like "Asia/Kolkata", or omit it for the config-wide one', e.timezone)
  }
}

const BADGE_KINDS = ['attendee', 'speaker', 'volunteer']
const isUrl = (v) => isStr(v) && /^https?:\/\/[^\s/]+/i.test(v.trim()) && !/\s/.test(v.trim())

// events[i].badges ({ attendee?, speaker?, volunteer? }) and events[i].album are
// the links the badge and photos emails carry. Both are optional here: `send`
// refuses a template that needs one that is missing, naming the key.
function checkLinks(e, at) {
  if (e.album !== undefined && !isUrl(e.album)) fail(`${at}.album`, 'the https:// link to the event photos album, or omit it', e.album)
  if (e.badges === undefined) return
  if (!e.badges || typeof e.badges !== 'object' || Array.isArray(e.badges)) {
    return fail(`${at}.badges`, `an object like { attendee: "https://…" } with keys from ${BADGE_KINDS.join(', ')}, or omit it`, e.badges)
  }
  for (const [k, v] of Object.entries(e.badges)) {
    if (!BADGE_KINDS.includes(k)) fail(`${at}.badges.${k}`, `one of ${BADGE_KINDS.join(' | ')}`, v)
    else if (!isUrl(v)) fail(`${at}.badges.${k}`, 'the https:// link to that badge', v)
  }
}

function checkRatingTags(tags, at) {
  if (tags === undefined) return
  if (!Array.isArray(tags) || tags.length < 1 || tags.length > 12 || tags.some((t) => !isStr(t) || t.length > 30)) {
    fail(`${at}.ratingTags`, 'an array of 1 to 12 tags, each 1 to 30 characters, or omit it for the default list', tags)
  }
}

function checkTracks(tracks, at) {
  if (!isArr(tracks)) return fail(`${at}.tracks`, 'a non-empty array', tracks)
  const ids = new Set()
  tracks.forEach((t, i) => {
    if (!isStr(t.id)) fail(`${at}.tracks[${i}].id`, 'a short slug', t.id)
    else if (ids.has(t.id)) fail(`${at}.tracks[${i}].id`, 'a unique id', t.id)
    else ids.add(t.id)
    if (!isStr(t.label)) fail(`${at}.tracks[${i}].label`, 'the name shown to participants', t.label)
  })
}

function checkRubric(r, at) {
  if (!isArr(r?.dimensions)) return fail(`${at}.rubric.dimensions`, 'a non-empty array', r?.dimensions)
  const before = errors.length
  let total = 0
  const ids = new Set()
  r.dimensions.forEach((d, i) => {
    if (!isStr(d.id)) fail(`${at}.rubric.dimensions[${i}].id`, 'a slug', d.id)
    else if (ids.has(d.id)) fail(`${at}.rubric.dimensions[${i}].id`, 'a unique id', d.id)
    else ids.add(d.id)
    if (!isStr(d.label)) fail(`${at}.rubric.dimensions[${i}].label`, 'a label', d.label)
    if (typeof d.weight !== 'number' || d.weight <= 0) fail(`${at}.rubric.dimensions[${i}].weight`, 'a positive number', d.weight)
    else total += d.weight
  })
  // Weights that do not sum to 1 produce a weighted total on a scale nobody
  // expects, and it is invisible until somebody compares two teams.
  if (errors.length === before && Math.abs(total - 1) > 0.001) {
    fail(`${at}.rubric.dimensions[].weight`, 'weights summing to 1', Number(total.toFixed(3)))
  }
}

function checkScanKinds(kinds, at) {
  if (kinds === undefined) return                     // optional module
  if (!isArr(kinds)) return fail(`${at}.scanKinds`, 'a non-empty array, or omit it', kinds)
  const ids = new Set(kinds.map((k) => k.id))
  kinds.forEach((k, i) => {
    if (!isStr(k.id)) fail(`${at}.scanKinds[${i}].id`, 'a slug', k.id)
    if (!isStr(k.label)) fail(`${at}.scanKinds[${i}].label`, 'a label a volunteer will read', k.label)
    // A prerequisite pointing at a kind that does not exist would refuse every
    // scan of that kind, for everybody, silently.
    if (k.prerequisite && !ids.has(k.prerequisite)) {
      fail(`${at}.scanKinds[${i}].prerequisite`, `one of: ${[...ids].join(', ')}`, k.prerequisite)
    }
  })
}

function checkMail(m = {}) {
  if (!isStr(m.from)) fail('mail.from', 'a From address like "Event <hello@example.org>"', m.from)
  const providers = ['resend', 'usesend', 'smtp', 'console']
  if (!providers.includes(m.provider)) fail('mail.provider', `one of ${providers.join(' | ')}`, m.provider)
}

function checkSite(s) {
  if (!s || typeof s !== 'object') return fail('site', 'a { name, url } block for the community', s)
  if (!isStr(s.name)) fail('site.name', "the community's name", s.name)
  if (!isStr(s.url)) fail('site.url', 'the public URL of the site, like "https://example.org"', s.url)
}

// Listed here rather than imported from lib/coach/providers, which imports this
// module — and a cycle between config loading and provider loading would be a
// mystery to debug for the sake of removing one short array.
const COACH_PROVIDERS = ['echo', 'gemini', 'adk']

function checkCoach(c, modules, at) {
  if (c === undefined) {
    // Switching the module on without saying what should review is a silent
    // no-op otherwise: the sweep runs, every team "reviews" against the echo
    // placeholder, and nothing says the model was never called.
    if (modules.coach) {
      fail(`${at}.coach`, `a { provider } block when modules.coach is on — one of ${COACH_PROVIDERS.join(' | ')}`, undefined)
    }
    return
  }
  if (!c || typeof c !== 'object') return fail(`${at}.coach`, 'an object, or omit it', c)
  if (!COACH_PROVIDERS.includes(c.provider)) {
    fail(`${at}.coach.provider`, `one of ${COACH_PROVIDERS.join(' | ')}`, c.provider)
  }
  if (c.model !== undefined && !isStr(c.model)) {
    fail(`${at}.coach.model`, 'a pinned model id like "gemini-3.6-flash", or omit it for the default', c.model)
  }
}

// events[i].feedback.questions: { ratings: [[id, label]…], open: [[id, label]…] },
// the same pairs the form is drawn from. Either list may be left out.
function checkFeedback(f, at) {
  if (f === undefined) return
  if (!f || typeof f !== 'object' || Array.isArray(f)) return fail(`${at}.feedback`, 'an object like { questions: { ratings, open } }, or omit it', f)
  const q = f.questions
  if (q === undefined) return
  if (!q || typeof q !== 'object' || Array.isArray(q)) return fail(`${at}.feedback.questions`, 'an object like { ratings: [[id, label]], open: [[id, label]] }', q)
  for (const list of ['ratings', 'open']) {
    const rows = q[list]
    if (rows === undefined) continue
    const ok = Array.isArray(rows) && rows.every((r) => Array.isArray(r) && r.length === 2 && isStr(r[0]) && isStr(r[1]))
    if (!ok) fail(`${at}.feedback.questions.${list}`, 'a list of [id, label] pairs, like [["wifi", "Wi-Fi"]]', rows)
  }
}

// A buildathon-agent config ran one event from top-level blocks. Read today, it
// validated — with zero events — and every feature was silently off. Each old
// block is named, with where it went.
const LEGACY_TOP_LEVEL = ['event', 'tracks', 'rubric', 'awards', 'scanKinds', 'milestones', 'modules']
const MOVED = 'moved into events[] — see docs/MIGRATION.md (From buildathon-agent)'

function checkLegacy(config) {
  for (const key of LEGACY_TOP_LEVEL) {
    if (config[key] !== undefined) errors.push(`  ${key} ${MOVED}`)
  }
  if (config.site && typeof config.site === 'object' && config.site.events !== undefined) {
    errors.push(`  site.events ${MOVED}`)
  }
}

function checkEvents(config) {
  checkLegacy(config)
  const events = config.events
  if (events === undefined) return
  if (!Array.isArray(events)) return fail('events', 'an array of events', events)
  const seen = new Set()
  events.forEach((e, i) => {
    const at = `events[${i}]`
    if (!e || typeof e !== 'object') return fail(at, 'an event object', e)
    checkEvent(e, at, seen)
    let modules = null
    try {
      modules = resolveModules(TYPES.includes(e.type) ? e.type : 'meetup', e.modules)
    } catch (err) {
      errors.push(`  ${at}.modules: ${err.message}`)
    }
    if (!modules) return
    // The hackathon blocks are the event's own, and required only where the
    // feature that reads them is on: a meetup has no rubric to forget.
    if (modules.judging) {
      checkTracks(e.tracks, at)
      checkRubric(e.rubric, at)
    } else {
      if (e.tracks !== undefined) checkTracks(e.tracks, at)
      if (e.rubric !== undefined) checkRubric(e.rubric, at)
    }
    errors.push(...checkAgenda(e, at).errors)
    checkRatingTags(e.ratingTags, at)
    checkScanKinds(e.scanKinds, at)
    checkCoach(e.coach, modules, at)
    checkFeedback(e.feedback, at)
    errors.push(...checkCertificates(e, modules, at))
    checkLinks(e, at)
  })
}

/**
 * The per-event problems only, as lines. Empty means every event is sound.
 *
 * Separate from validate() so the events list can be read — by the public
 * pages, by `?event=` resolution — without also demanding a mail provider.
 */
export function eventErrors(config) {
  errors.length = 0
  checkEvents(config || {})
  return [...errors]
}

export function validate(config) {
  errors.length = 0
  if (!config || typeof config !== 'object') {
    throw new Error('community.config.js must export a configuration object as its default export.')
  }
  checkSite(config.site)
  if (!isStr(config.timezone)) fail('timezone', 'an IANA timezone like "Asia/Kolkata"', config.timezone)
  checkMail(config.mail)
  checkEvents(config)
  if (errors.length) {
    throw new Error(`community.config.js is not valid:\n${errors.join('\n')}\n`)
  }
  return config
}

let cached = null

/**
 * The config, from the environment if it is there and from a file otherwise.
 *
 * A FILE CANNOT BE RELIED ON IN A SERVERLESS DEPLOYMENT, and this is not a
 * theoretical worry — it is why the first deploy of this platform 500'd on
 * every route. Two separate reasons, and the second survives fixing the first:
 *
 *   `community.config.js` is gitignored, so it is never uploaded. Obvious in
 *     hindsight, invisible until somebody deploys.
 *   Pointing COMMUNITY_CONFIG at the committed example does not help either.
 *     The file is loaded through a DYNAMIC import, the platform's bundler
 *     traces static imports to decide what to ship, and a path assembled at
 *     runtime is not something it can see. The example is in the repository and
 *     still absent from the deployment.
 *
 * So: COMMUNITY_CONFIG_JSON carries the whole config as JSON and needs no file
 * to exist. The file path stays the documented route for self-hosting, where it
 * works and is far nicer to edit.
 */
/**
 * The config object, however it was supplied, WITHOUT validating it.
 *
 * Split out of loadConfig because not everything that reads the config is
 * running an event. The public reading pages — the front page, the archive,
 * every event write-up — need the `site` block and nothing else, and they are
 * prose: a community that wants a website should not have to invent a judging
 * rubric, four tracks and a mail provider before it can serve one.
 *
 * Validation stays exactly where it was for everything operational. This is a
 * second door into the same object, not a way around the checks.
 */
export async function readConfigModule(file = process.env.COMMUNITY_CONFIG || 'community.config.js') {
  const inline = process.env.COMMUNITY_CONFIG_JSON
  if (inline && inline.trim()) {
    try {
      return JSON.parse(inline)
    } catch (e) {
      // Naming the variable matters: this arrives from a dashboard field where
      // a stray quote is easy and the stack trace points at neither.
      throw new Error(`COMMUNITY_CONFIG_JSON is not valid JSON: ${e.message}`)
    }
  }

  const path = resolve(process.cwd(), file)
  if (!existsSync(path)) {
    throw new Error(
      `No config at ${path}. Copy community.config.example.js to community.config.js and edit it. `
      + 'On a serverless host set COMMUNITY_CONFIG_JSON instead — a file next to the code is not '
      + 'guaranteed to be deployed with it.',
    )
  }
  const mod = await import(pathToFileURL(path).href)
  return mod.default
}

export async function loadConfig(file = process.env.COMMUNITY_CONFIG || 'community.config.js') {
  if (cached) return cached
  cached = validate(await readConfigModule(file))
  return cached
}

/**
 * The `mail` block, validated on its own.
 *
 * Sending needs an address and a provider. It does NOT need four tracks, a
 * judging rubric or a pair of event dates — a community confirming somebody's
 * registration is not running a hackathon, and requiring one to send one email
 * is the same coupling loadSiteConfig() exists to undo.
 *
 * Still STRICT about what it does need, and for the reason validation is strict
 * everywhere else: a missing `from` surfaces as a provider rejecting a message
 * nobody sees fail, and the person who registered simply never hears anything.
 * The check is the same checkMail() the full config runs — this is a narrower
 * door, not a softer one.
 */
export async function loadMailConfig(file = process.env.COMMUNITY_CONFIG || 'community.config.js') {
  const raw = await readConfigModule(file)
  errors.length = 0
  checkMail(raw?.mail)
  if (errors.length) {
    throw new Error(`mail is not configured:\n${errors.join('\n')}\n`)
  }
  // The site's own URL travels with the mail config. An unsubscribe link needs
  // an origin, and mail.from is not one — this keeps the canonical host in
  // site.url rather than inventing a second place to be wrong about it.
  return { mail: { ...raw.mail, siteUrl: raw.mail.siteUrl || raw?.site?.url || null } }
}

/**
 * Just the `site` block, unvalidated and never throwing on a missing file.
 *
 * Returns null when there is no config at all, which is an ordinary state
 * rather than an error: the test suite does not write one, and an adopter
 * running a plain hackathon has no site block to read.
 */
export async function loadSiteConfig(file = process.env.COMMUNITY_CONFIG || 'community.config.js') {
  try {
    return await readConfigModule(file)
  } catch (e) {
    console.error(`site config: ${e.message}`)
    return null
  }
}

/**
 * Whether at least one event is configured, and every event is sound.
 *
 * A community site with a `site` block and no events yet is a normal state
 * rather than a broken one. Deliberately not the whole validate(): a site
 * that lists its meetups has events even before anybody has set up mail.
 * Which features those events switch on is a separate question, answered by
 * enabledAnywhere() in lib/events.js.
 *
 * Remembered once known, because the answer cannot change without a deploy.
 */
let configured = null
export async function eventsConfigured(file = process.env.COMMUNITY_CONFIG || 'community.config.js') {
  if (configured !== null) return configured
  try {
    const raw = await readConfigModule(file)
    configured = Array.isArray(raw?.events) && raw.events.length > 0 && eventErrors(raw).length === 0
  } catch {
    configured = false
  }
  return configured
}

export const _resetForTests = () => { cached = null; configured = null }
