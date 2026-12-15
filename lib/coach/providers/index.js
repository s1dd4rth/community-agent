// Config in, `ask` out.
//
// `coachOne(row, ask)` takes the model as an argument and always has — the
// module deliberately knows nothing about which one you use. What was missing
// was anything that supplied it, so the coach was a feature you could switch on
// and then discover had no way to run. This is that missing half, and it stays
// on this side of the boundary: `lib/coach/index.js` still never imports a
// provider, and a caller with its own `ask` can ignore this file entirely.
import { loadConfig } from '../../config.js'
import { viewFor } from '../../events.js'

export const PROVIDERS = ['echo', 'gemini', 'adk']

const load = {
  echo: () => import('./echo.js'),
  gemini: () => import('./gemini.js'),
  adk: () => import('./adk.js'),
}

/**
 * Build the `ask` function for a provider.
 *
 * @param {string} provider one of PROVIDERS
 * @param {object} options  passed through to the provider (apiKey, model, …)
 * @returns {Promise<(input: object) => Promise<{verdict: string, feedback: string}>>}
 */
export async function askWith(provider, options = {}) {
  if (!load[provider]) {
    throw new Error(`coach: unknown provider ${JSON.stringify(provider)}. Expected one of ${PROVIDERS.join(' | ')}.`)
  }
  const mod = await load[provider]()
  return (input) => mod.ask(input, options)
}

/**
 * The `ask` this event is configured for.
 *
 * Reads the event's own `coach` block from community.config.js — the event
 * named, or the only one with the coach switched on. An event with no block
 * gets `echo`, which cannot reach a model or a participant. That is the same
 * default as mail's `console` provider and it is chosen for the same reason:
 * the accident should be harmless.
 */
export async function askFromConfig(overrides = {}, { eventSlug } = {}) {
  const config = viewFor(await loadConfig(), eventSlug, 'coach')
  const { provider = 'echo', ...options } = config.coach || {}
  return askWith(provider, { ...options, ...overrides })
}
