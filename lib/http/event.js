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
 * `bound` is the event a credential was issued for — a station token or a
 * judge code minted for one event. It answers for a request that names none,
 * and a request naming a different one is refused: a desk at one hackathon
 * recording into another is a mistake, never a feature. '' (a credential from
 * before events existed) binds nothing.
 *
 * @returns {Promise<{ view: object, slug: string } | { response: Response }>}
 */
export async function eventFrom(url, body, featureId, bound = '') {
  const config = await loadConfig()
  let asked = url?.searchParams?.get('event') ?? body?.event ?? null
  if (bound) {
    if (asked && String(asked).trim().toLowerCase() !== bound) {
      // An event with the feature off is still a 404 first: it has no route
      // for this credential to be wrong about.
      const named = pickEvent(config, asked, featureId)
      if (named.error) return { response: refusal(named) }
      return { response: json({ ok: false, error: 'wrong_event', detail: `This credential is for ${bound}.` }, 403) }
    }
    asked = bound
  }
  const picked = pickEvent(config, asked, featureId)
  if (picked.error) return { response: refusal(picked) }
  return { view: forEvent(config, picked.slug), slug: picked.slug }
}
