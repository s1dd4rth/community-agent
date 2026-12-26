// A router with no framework behind it.
//
// Deliberately tiny. This has to run unchanged on a laptop, on a $5 VPS and on
// a serverless platform, and every framework it could have used is a reason it
// would not run somewhere. It takes a Request and returns a Response — the
// shape Node 18+, Vercel, Cloudflare and Deno all speak natively.
import { enabledNow } from '../events.js'
import { buildId } from '../build-id.js'

const routes = []
const fallbacks = []

/**
 * `feature` is the FEATURES id a route serves. When no event switches it on,
 * the route answers exactly as if it did not exist — the same 404 as an unknown
 * path — and the handler never runs, so it can never reach for a table that
 * was not created. A route with no feature is always on: the public pages,
 * unsubscribing, the signing-key check.
 */
export const route = (method, path, handler, { feature } = {}) => routes.push({ method, path, handler, feature })

/**
 * What answers when no route matches.
 *
 * Exact-match routing is right for an API and wrong for a single-page app,
 * where every client-side path has to return the same shell. Rather than teach
 * the router about patterns — which it has stayed small by refusing to do —
 * the misses go to handlers that decide for themselves.
 *
 * A handler returns null to mean "not mine", so an unknown /api path still
 * 404s as JSON instead of being handed an HTML page. That contract is what
 * makes MORE THAN ONE of them work: they are tried in registration order and
 * the first non-null answer wins, which is the same precedence rule the
 * import order in app.js already relies on. The public pages claim the paths
 * they own; the SPA shell, registered last, takes everything left.
 */
export const fallback = (handler) => { fallbacks.push(handler) }
export const get = (p, h, opts) => route('GET', p, h, opts)
export const post = (p, h, opts) => route('POST', p, h, opts)

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export const html = (body, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })

// The GETs this router invented itself, to answer a HEAD.
//
// A SET AND NOT A HEADER, because a header is something the caller can send.
// The first version marked the synthetic request with `x-head-request: 1` and
// read it back, which meant anyone could set that header on an ordinary GET and
// be treated as a monitor — opting themselves out of whatever isHead() is used
// to skip. In-process identity cannot be forged over the wire: this holds the
// exact objects handle() constructed, and nothing else can get into it.
//
// Weak, so a finished request is collectable and this does not become a slow
// leak of every HEAD the server has ever answered.
const synthetic = new WeakSet()

/**
 * Was this really a HEAD, arriving as the GET we rewrote it into?
 *
 * NOTHING CALLS THIS YET, and it is exported rather than deleted on purpose:
 * the moment anything here counts, meters or logs a request as a human action,
 * it has to ask. A monitor pinging once a minute is fourteen hundred imaginary
 * events a day, and wrong in the flattering direction is the kind of wrong
 * nobody goes looking for.
 */
export const isHead = (request) => synthetic.has(request)

/**
 * Answers a request. Every /api/* reply carries `x-build`, the build of the web app this server
 * serves, so an open page can notice a redeploy and reload (src/lib/buildCheck.js).
 */
export async function handle(request) {
  const res = await dispatch(request)
  if (!new URL(request.url).pathname.startsWith('/api/')) return res
  const headers = new Headers(res.headers)
  headers.set('x-build', buildId())
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

async function dispatch(request) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, '') || '/'

  // A HEAD IS A GET WITHOUT THE BODY, and until now it was a 404.
  //
  // Nothing matched `r.method === 'HEAD'` and no fallback claimed it, so every
  // page on the site — the front page included — answered HEAD with
  // not_found. Invisible from a browser, which only ever sends GET, and
  // perfectly visible to the things that use HEAD by default: uptime monitors,
  // link checkers, some crawlers deciding whether a URL is worth fetching, and
  // the scanners that pre-flight a List-Unsubscribe URL before a mail client
  // will offer the button.
  //
  // Handled here rather than in each route, because the correct behaviour is
  // mechanical: run what GET would run, keep the status and every header, drop
  // the body. Doing it per route would mean remembering, and the whole reason
  // this was broken is that nobody had reason to remember.
  //
  // The synthetic GET is remembered by identity rather than marked with a
  // header — see `synthetic` above for why the header version was a hole.
  if (request.method === 'HEAD') {
    const inner = new Request(request.url, { method: 'GET', headers: request.headers })
    synthetic.add(inner)
    const res = await dispatch(inner)
    return new Response(null, { status: res.status, headers: res.headers })
  }

  // request.method, not a rewritten copy of it: the HEAD branch above returns
  // through its own recursive call, so by here the method is already what it
  // says it is. The `method === 'HEAD' ? 'GET' : method` that used to sit here
  // could never be true and only made this line look conditional.
  const match = routes.find((r) => r.method === request.method && r.path === path)
  if (!match) {
    for (const handler of fallbacks) {
      try {
        const res = await handler(request, url, path)
        if (res) return res
      } catch (e) {
        // A THROW STOPS THE CHAIN, deliberately. Carrying on would hand the
        // path to the next handler, and the next one that claims anything is
        // the SPA shell — so a crash in the archive renderer would come back
        // as a 200 with an app shell in it, and the only sign anything was
        // wrong would be a line in a log nobody reads. A 500 is the honest
        // answer: something broke here, and it is this handler's path.
        console.error(`fallback ${request.method} ${path}:`, e)
        return json({ ok: false, error: 'server_error' }, 500)
      }
    }
    return json({ ok: false, error: 'not_found' }, 404)
  }
  if (match.feature && !await enabledNow(match.feature)) return json({ ok: false, error: 'not_found' }, 404)
  try {
    return await match.handler(request, url)
  } catch (e) {
    // Never leak a stack to a volunteer's phone. Log it, return something
    // a human can read out to whoever is fixing it.
    console.error(`${request.method} ${path}:`, e)
    return json({ ok: false, error: 'server_error', detail: String(e.message || e).slice(0, 200) }, 500)
  }
}

export const bearer = (request) => {
  const h = request.headers.get('authorization') || ''
  return h.startsWith('Bearer ') ? h.slice(7).trim() : ''
}
