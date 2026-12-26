// The events in a config, and the view of one of them the operational code
// reads through.
//
// Everything that runs ON THE DAY — scanning, judging, mentor notes, print,
// the coach — was written against one event's blocks at the top of the config:
// `config.tracks`, `config.rubric`, `config.scanKinds`. forEvent() builds that
// same shape for a single event, so that code keeps reading `view.tracks` and
// simply gets the tracks of the event it was asked about.
import { eventErrors, readConfigModule } from './config.js'
import { resolveModules, TYPES } from './features.js'

// The blocks that belong to one event rather than to the community.
const EVENT_BLOCKS = ['tracks', 'rubric', 'awards', 'scanKinds', 'milestones', 'coach']

function normalise(raw, config) {
  const type = TYPES.includes(raw.type) ? raw.type : 'meetup'
  return {
    ...raw,
    type,
    timezone: raw.timezone ?? config.timezone,
    modules: resolveModules(type, raw.modules),
  }
}

/** Every event, validated and normalised, soonest first. Throws on a bad one. */
export function listEvents(config) {
  const problems = eventErrors(config)
  if (problems.length) throw new Error(`events are not valid:\n${problems.join('\n')}\n`)
  return (config?.events || [])
    .map((e) => normalise(e, config))
    .sort((a, b) => a.start.localeCompare(b.start) || a.slug.localeCompare(b.slug))
}

/** One event by slug. The error names every real slug, because the typo is usually obvious next to them. */
export function getEvent(config, slug) {
  const events = listEvents(config)
  const found = events.find((e) => e.slug === slug)
  if (!found) {
    const names = events.map((e) => e.slug).sort().join(', ')
    throw new Error(`No event "${slug}". Events: ${names || '(none)'}`)
  }
  return found
}

/**
 * The config as one event sees it: every config-wide block, plus this event's
 * own hackathon blocks and resolved modules at the top level where the
 * single-event code has always looked for them.
 */
export function forEvent(config, slug) {
  const event = getEvent(config, slug)
  const { events: _all, ...wide } = config
  const view = { ...wide, event, modules: event.modules }
  for (const k of EVENT_BLOCKS) view[k] = event[k]
  return view
}

// Said once per process, not once per request: every gated route asks.
let warnedInvalid = false
export const _resetWarningsForTests = () => { warnedInvalid = false }

/**
 * Whether any event switches the feature on. A broken config switches nothing
 * on — and says so, once, with the validation message: otherwise every route
 * answers 404 and nothing anywhere explains why.
 */
export function enabledAnywhere(config, featureId) {
  try {
    return listEvents(config).some((e) => e.modules[featureId])
  } catch (e) {
    if (!warnedInvalid) {
      warnedInvalid = true
      console.error(`features: the config is not valid, so every feature is off until it is fixed.\n${e.message}`)
    }
    return false
  }
}

/**
 * enabledAnywhere() against the config as it is now: read per call, never
 * cached, so a gate and the handler behind it agree with the config a test or
 * a redeploy just swapped in. Reading is cheap — an inline config is one
 * JSON.parse and a file config is already in the module cache. No config at
 * all switches nothing on.
 */
export async function enabledNow(featureId) {
  try {
    return enabledAnywhere(await readConfigModule(), featureId)
  } catch {
    return false
  }
}

/**
 * Which event a request means.
 *
 * A slug, if it names a real event. No slug: the only event that has the
 * feature switched on, when there is exactly one — so a deployment running
 * one hackathon keeps working with requests that never said which. Anything
 * else is ambiguous, and is answered with the slugs to choose from rather
 * than a guess that records people under the wrong event.
 *
 * A named event with the feature off is `not_found`; the slugs offered are
 * only those of events with the feature on.
 *
 * @returns {{ slug: string } | { error: 'event_required' | 'unknown_event', events: string[] } | { error: 'not_found' }}
 */
export function pickEvent(config, slug, featureId) {
  const events = listEvents(config)
  // Only the events that can serve this: listing a meetup to a judging screen
  // offers a choice that would be refused.
  const eligible = events.filter((e) => !featureId || e.modules[featureId])
  const slugs = eligible.map((e) => e.slug)
  const asked = String(slug ?? '').trim().toLowerCase()
  if (asked) {
    const named = events.find((e) => e.slug === asked)
    if (!named) return { error: 'unknown_event', events: slugs }
    // A real event with the feature switched off answers exactly as if the
    // feature did not exist: a disabled feature has no routes.
    if (featureId && !named.modules[featureId]) return { error: 'not_found' }
    return { slug: asked }
  }
  if (eligible.length === 1) return { slug: eligible[0].slug }
  return { error: 'event_required', events: slugs }
}

/**
 * forEvent() for code that may not have been told which event: the slug if
 * given, otherwise the only event with the feature on. Throws a sentence when
 * that is ambiguous, carrying `code` and `events` for a route to answer with.
 */
export function viewFor(config, slug, featureId) {
  const picked = pickEvent(config, slug, featureId)
  if (picked.error) {
    const err = new Error(
      picked.error === 'not_found' ? `Event "${slug}" does not have ${featureId} switched on`
        : picked.error === 'unknown_event' ? `No event "${slug}". Events: ${picked.events.join(', ')}`
          : `Say which event (?event=): ${picked.events.join(', ')}`)
    err.code = picked.error
    err.events = picked.events
    throw err
  }
  return forEvent(config, picked.slug)
}

/**
 * The guard every event-scoped query sits behind.
 *
 * One database holds every event, so a query that forgets to say which one
 * does not fail — it quietly reads across all of them, and a check-in at one
 * hackathon turns up in another's counts. Required, then, and loudly: a slug
 * is a string ('' names the rows a single-event deployment wrote before events
 * existed), and anything else is a caller that forgot.
 */
export function requireEventSlug(eventSlug) {
  if (typeof eventSlug !== 'string') throw new Error('eventSlug is required')
  return eventSlug
}
