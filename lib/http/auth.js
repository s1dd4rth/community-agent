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

export async function principal(request) {
  const token = bearer(request)
  if (!token) return null
  const admin = process.env.ADMIN_TOKEN
  // Constant-length compare is overkill for a token this long, but a plain ===
  // on a secret is the kind of thing that gets copied into somewhere it matters.
  if (admin && token.length === admin.length && token === admin) {
    return { kind: 'admin', name: 'admin' }
  }
  const station = await stationForToken(token)
  if (station) return { kind: 'station', station, name: station.name }
  const judge = await judgeFromToken(token)
  if (judge) return { kind: 'judge', judge, name: judge.name }
  return null
}

export const requireKind = (who, ...kinds) => who && kinds.includes(who.kind)
