// GET /api/features, shared by every screen, with a deadline.
//
// null means the answer could not be had, which is not the same as "nothing is
// on" — the server gates every route anyway, so the app then offers every
// screen and lets the server say no. Two things made that fallback not work:
//
//   No deadline. A request that hung (a cold serverless start, a captive
//   portal at the venue) left the whole app on "Loading…", including /scan and
//   /checkin, which do not need the answer at all. It now gives up after 5 s.
//
//   A failure cached for the page's life. One bad moment meant every screen
//   for the rest of the day was the fallback. Only a success is kept now; the
//   next caller (the next navigation) asks again.
export const FEATURES_TIMEOUT_MS = 5000

let cached = null

export function loadFeatures({ fetchImpl = (...a) => fetch(...a), timeoutMs = FEATURES_TIMEOUT_MS } = {}) {
  if (cached) return cached
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const attempt = Promise.resolve()
    .then(() => fetchImpl('/api/features', { signal: controller.signal }))
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((d) => d.events || [])
    .catch(() => {
      if (cached === attempt) cached = null
      return null
    })
    .finally(() => clearTimeout(timer))
  cached = attempt
  return attempt
}

export const _resetFeaturesForTests = () => { cached = null }
