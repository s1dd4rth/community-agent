// A router with no dependencies.
//
// Deliberately tiny. This has to run unchanged on a laptop, on a $5 VPS and on
// a serverless platform, and every framework it could have used is a reason it
// would not run somewhere. It takes a Request and returns a Response — the
// shape Node 18+, Vercel, Cloudflare and Deno all speak natively.
const routes = []
const fallbacks = []

export const route = (method, path, handler) => routes.push({ method, path, handler })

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
export const get = (p, h) => route('GET', p, h)
export const post = (p, h) => route('POST', p, h)

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export const html = (body, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })

export async function handle(request) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, '') || '/'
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
