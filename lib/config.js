// Loads and validates hackathon.config.js.
//
// Validation is strict and fails at startup, not at the moment a handler
// reaches for a missing field. The alternative — a config typo surfacing as
// `undefined` in an email subject line at 3 AM on event day — is exactly the
// class of failure this platform exists to prevent.
//
// Every error names the path that is wrong and what was expected, because the
// person hitting it is setting up their first event and has no mental model of
// the schema yet.

import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'

const errors = []
const fail = (path, expected, got) =>
  errors.push(`  ${path}: expected ${expected}${got === undefined ? ' (missing)' : `, got ${JSON.stringify(got)}`}`)

const isStr = (v) => typeof v === 'string' && v.trim().length > 0
const isArr = (v) => Array.isArray(v) && v.length > 0

function checkEvent(e = {}) {
  if (!isStr(e.name)) fail('event.name', 'a non-empty string', e.name)
  if (!isStr(e.timezone)) fail('event.timezone', 'an IANA timezone like "Asia/Kolkata"', e.timezone)
  if (!isStr(e.site)) fail('event.site', 'the public URL of the event site', e.site)
  for (const k of ['start', 'end']) {
    if (!isStr(e[k]) || Number.isNaN(Date.parse(e[k]))) fail(`event.${k}`, 'an ISO date like "2026-08-08"', e[k])
  }
  if (isStr(e.start) && isStr(e.end) && Date.parse(e.end) < Date.parse(e.start)) {
    fail('event.end', 'a date on or after event.start', e.end)
  }
}

function checkTracks(tracks) {
  if (!isArr(tracks)) return fail('tracks', 'a non-empty array', tracks)
  const ids = new Set()
  tracks.forEach((t, i) => {
    if (!isStr(t.id)) fail(`tracks[${i}].id`, 'a short slug', t.id)
    else if (ids.has(t.id)) fail(`tracks[${i}].id`, 'a unique id', t.id)
    else ids.add(t.id)
    if (!isStr(t.label)) fail(`tracks[${i}].label`, 'the name shown to participants', t.label)
  })
}

function checkRubric(r = {}) {
  if (!isArr(r.dimensions)) return fail('rubric.dimensions', 'a non-empty array', r.dimensions)
  let total = 0
  const ids = new Set()
  r.dimensions.forEach((d, i) => {
    if (!isStr(d.id)) fail(`rubric.dimensions[${i}].id`, 'a slug', d.id)
    else if (ids.has(d.id)) fail(`rubric.dimensions[${i}].id`, 'a unique id', d.id)
    else ids.add(d.id)
    if (!isStr(d.label)) fail(`rubric.dimensions[${i}].label`, 'a label', d.label)
    if (typeof d.weight !== 'number' || d.weight <= 0) fail(`rubric.dimensions[${i}].weight`, 'a positive number', d.weight)
    else total += d.weight
  })
  // Weights that do not sum to 1 produce a weighted total on a scale nobody
  // expects, and it is invisible until somebody compares two teams.
  if (errors.length === 0 && Math.abs(total - 1) > 0.001) {
    fail('rubric.dimensions[].weight', 'weights summing to 1', Number(total.toFixed(3)))
  }
}

function checkScanKinds(kinds) {
  if (kinds === undefined) return                     // optional module
  if (!isArr(kinds)) return fail('scanKinds', 'a non-empty array, or omit it', kinds)
  const ids = new Set(kinds.map((k) => k.id))
  kinds.forEach((k, i) => {
    if (!isStr(k.id)) fail(`scanKinds[${i}].id`, 'a slug', k.id)
    if (!isStr(k.label)) fail(`scanKinds[${i}].label`, 'a label a volunteer will read', k.label)
    // A prerequisite pointing at a kind that does not exist would refuse every
    // scan of that kind, for everybody, silently.
    if (k.prerequisite && !ids.has(k.prerequisite)) {
      fail(`scanKinds[${i}].prerequisite`, `one of: ${[...ids].join(', ')}`, k.prerequisite)
    }
  })
}

function checkMail(m = {}) {
  if (!isStr(m.from)) fail('mail.from', 'a From address like "Event <hello@example.org>"', m.from)
  const providers = ['resend', 'usesend', 'smtp', 'console']
  if (!providers.includes(m.provider)) fail('mail.provider', `one of ${providers.join(' | ')}`, m.provider)
}

// Listed here rather than imported from lib/coach/providers, which imports this
// module — and a cycle between config loading and provider loading would be a
// mystery to debug for the sake of removing one short array.
const COACH_PROVIDERS = ['echo', 'gemini', 'adk']

function checkCoach(c, modules = {}) {
  if (c === undefined) {
    // Switching the module on without saying what should review is a silent
    // no-op otherwise: the sweep runs, every team "reviews" against the echo
    // placeholder, and nothing says the model was never called.
    if (modules.coach) {
      fail('coach', `a { provider } block when modules.coach is on — one of ${COACH_PROVIDERS.join(' | ')}`, undefined)
    }
    return
  }
  if (typeof c !== 'object') return fail('coach', 'an object, or omit it', c)
  if (!COACH_PROVIDERS.includes(c.provider)) {
    fail('coach.provider', `one of ${COACH_PROVIDERS.join(' | ')}`, c.provider)
  }
  if (c.model !== undefined && !isStr(c.model)) {
    fail('coach.model', 'a pinned model id like "gemini-3.6-flash", or omit it for the default', c.model)
  }
}

export function validate(config) {
  errors.length = 0
  if (!config || typeof config !== 'object') {
    throw new Error('hackathon.config.js must export a configuration object as its default export.')
  }
  checkEvent(config.event)
  checkTracks(config.tracks)
  checkRubric(config.rubric)
  checkScanKinds(config.scanKinds)
  checkMail(config.mail)
  checkCoach(config.coach, config.modules)
  if (errors.length) {
    throw new Error(`hackathon.config.js is not valid:\n${errors.join('\n')}\n`)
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
 *   `hackathon.config.js` is gitignored, so it is never uploaded. Obvious in
 *     hindsight, invisible until somebody deploys.
 *   Pointing HACKATHON_CONFIG at the committed example does not help either.
 *     The file is loaded through a DYNAMIC import, the platform's bundler
 *     traces static imports to decide what to ship, and a path assembled at
 *     runtime is not something it can see. The example is in the repository and
 *     still absent from the deployment.
 *
 * So: HACKATHON_CONFIG_JSON carries the whole config as JSON and needs no file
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
export async function readConfigModule(file = process.env.HACKATHON_CONFIG || 'hackathon.config.js') {
  const inline = process.env.HACKATHON_CONFIG_JSON
  if (inline && inline.trim()) {
    try {
      return JSON.parse(inline)
    } catch (e) {
      // Naming the variable matters: this arrives from a dashboard field where
      // a stray quote is easy and the stack trace points at neither.
      throw new Error(`HACKATHON_CONFIG_JSON is not valid JSON: ${e.message}`)
    }
  }

  const path = resolve(process.cwd(), file)
  if (!existsSync(path)) {
    throw new Error(
      `No config at ${path}. Copy hackathon.config.example.js to hackathon.config.js and edit it. `
      + 'On a serverless host set HACKATHON_CONFIG_JSON instead — a file next to the code is not '
      + 'guaranteed to be deployed with it.',
    )
  }
  const mod = await import(pathToFileURL(path).href)
  return mod.default
}

export async function loadConfig(file = process.env.HACKATHON_CONFIG || 'hackathon.config.js') {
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
export async function loadMailConfig(file = process.env.HACKATHON_CONFIG || 'hackathon.config.js') {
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
export async function loadSiteConfig(file = process.env.HACKATHON_CONFIG || 'hackathon.config.js') {
  try {
    return await readConfigModule(file)
  } catch (e) {
    console.error(`site config: ${e.message}`)
    return null
  }
}

/**
 * Whether this deployment is running a hackathon at all.
 *
 * A community site built on this platform can have a `site` block and no
 * `event`, tracks or rubric, and that is a normal state rather than a broken
 * one. The screens and endpoints that only make sense for a hackathon —
 * sign-up with no event, teams, judging, badges, the scanner — ask this before
 * they answer, so a site that never set one up does not serve a form that
 * records people under no event at all.
 *
 * Remembered once known, because the answer cannot change without a deploy.
 */
let configured = null
export async function hackathonConfigured(file = process.env.HACKATHON_CONFIG || 'hackathon.config.js') {
  if (configured !== null) return configured
  try {
    await loadConfig(file)
    configured = true
  } catch {
    configured = false
  }
  return configured
}

export const _resetForTests = () => { cached = null; configured = null }
