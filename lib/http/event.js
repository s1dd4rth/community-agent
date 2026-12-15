// Which event a request is about.
//
// `?event=<slug>` on a GET, or `event` in a POST's body. A request that names
// none still works where there is exactly one event with the feature it
// serves — the scanner and the judging screen of a deployment running one
// hackathon never had to say which. Anywhere else the answer is a 400 that
// lists the slugs, rather than a guess that files somebody under the wrong
// event.
import { json } from './router.js'
import { loadConfig } from '../config.js'
import { pickEvent, forEvent } from '../events.js'

/**
 * The answer for a pickEvent() refusal. An event with the feature off gets the
 * same 404 as an unknown route, so a disabled feature is indistinguishable
 * from an absent one.
 */
export const refusal = (picked) => (picked.error === 'not_found'
  ? json({ ok: false, error: 'not_found' }, 404)
  : json({ ok: false, error: picked.error, events: picked.events }, 400))

/**
 * @returns {Promise<{ view: object, slug: string } | { response: Response }>}
 */
export async function eventFrom(url, body, featureId) {
  const config = await loadConfig()
  const asked = url?.searchParams?.get('event') ?? body?.event ?? null
  const picked = pickEvent(config, asked, featureId)
  if (picked.error) return { response: refusal(picked) }
  return { view: forEvent(config, picked.slug), slug: picked.slug }
}
