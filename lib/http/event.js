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
 * recording into another is a mistake, never a feature.
 *
 * '' is a credential from before events existed. It is REFUSED, not treated as
 * unbound: unbound, an old desk token or judge code worked at every event on
 * the deployment. `bound` undefined (an admin, or a route with no credential
 * binding) is the only "any event" case.
 *
 * @returns {Promise<{ view: object, slug: string } | { response: Response }>}
 */
export async function eventFrom(url, body, featureId, bound) {
  if (bound === '') return { response: needsEvent() }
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

/** The answer for a station token or judge code minted before events existed. */
export const CREDENTIAL_NEEDS_EVENT = 'This credential was issued before events existed, so it belongs to no event. '
  + 'Ask the organiser to issue a new one for the event (stations.mint() or judging.addJudge()), '
  + "or to backfill it with the SQL in docs/MIGRATION.md (update stations / judges set event_slug = '<slug>' where event_slug = '')."
export const needsEvent = () => json({ ok: false, error: 'credential_needs_event', message: CREDENTIAL_NEEDS_EVENT }, 403)
