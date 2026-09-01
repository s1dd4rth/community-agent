// Who is calling.
//
// Three kinds of credential, deliberately separate:
//
//   ADMIN_TOKEN   one value in the environment. Can do anything.
//   station token one per physical desk. Can record scans, nothing else.
//   judge code    one per person. Can submit their own scorecards.
//
// A station token is NOT the admin token, and this is the one place that
// matters most: volunteers hold station tokens on their own phones for two
// days. If that credential could delete registrations, twenty people would be
// carrying the keys to the event in their pockets.
import { stationForToken } from '../scanning.js'
import { judgeFromToken } from '../judging.js'
import { bearer } from './router.js'

/**
 * A credential lookup that cannot grant access by failing.
 *
 * The station and judge tables belong to an event being RUN. A deployment that
 * is only a community website never creates them — bin/setup.mjs says so in as
 * many words — and until now that meant every wrong token threw `relation
 * "stations" does not exist` out of here and became a 500. Not a leak, but the
 * wrong answer: a bad token is a 401, and a 500 tells whoever sent it that they
 * found something, while burying real database trouble in the same noise.
 *
 * Failing CLOSED is the only safe direction. An error means we could not
 * confirm this credential, and a credential we cannot confirm is one we do not
 * honour. It is logged rather than swallowed, so a genuine outage looks like an
 * outage instead of a sudden run of invalid tokens.
 */
async function lookup(what, fn, token) {
  try {
    return await fn(token)
  } catch (err) {
    const missing = /relation .* does not exist/i.test(String(err?.message))
    // A table that was never created is the ordinary case for a site-only
    // deployment and is not worth a line per request. Anything else is.
    if (!missing) console.error(`auth: could not check the ${what} credential:`, err?.message || err)
    return null
  }
}

export async function principal(request) {
  const token = bearer(request)
  if (!token) return null
  const admin = process.env.ADMIN_TOKEN
  // Constant-length compare is overkill for a token this long, but a plain ===
  // on a secret is the kind of thing that gets copied into somewhere it matters.
  if (admin && token.length === admin.length && token === admin) {
    return { kind: 'admin', name: 'admin' }
  }
  const station = await lookup('station', stationForToken, token)
  if (station) return { kind: 'station', station, name: station.name }
  const judge = await lookup('judge', judgeFromToken, token)
  if (judge) return { kind: 'judge', judge, name: judge.name }
  return null
}

export const requireKind = (who, ...kinds) => who && kinds.includes(who.kind)
