// Vercel adapter. One function for every route, because the Hobby plan allows
// twelve and a file per endpoint hits that ceiling immediately.
//
// WHY THIS TRANSLATES INSTEAD OF FORWARDING. The router speaks Request and
// Response — the shape Node 18+, Vercel, Cloudflare and Deno all understand —
// and this file used to hand Vercel's argument straight to it. Two things went
// wrong with that, and both looked like a working deployment:
//
// - On Vercel's Node runtime the argument can be Node's own IncomingMessage,
//   whose `.url` is a bare path like "/events" rather than an absolute URL, and
//   `new URL("/events")` throws before any route is reached.
// - Behind a catch-all `rewrites` entry, the URL the function sees is the
//   rewrite's destination, so every request arrived as "/api". Every path was
//   answered with the app shell — /events, /robots.txt, the API itself — and
//   every screen got the same title, because the server could not tell /scan
//   from /ops. vercel.json now uses `routes`, which keep the original path.
//
// Each one hid behind the same fact: the app shell renders in the browser from
// the browser's own address, so the screens looked right while nothing behind
// them was. Both request shapes are handled rather than one guessed at.
import { handle } from '../lib/http/app.js'
export const config = { runtime: 'nodejs' }

const read = (req) => new Promise((resolve, reject) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => resolve(Buffer.concat(chunks)))
  req.on('error', reject)
})

export default async function handler(req, res) {
  // A real web Request: nothing to translate, and no `res` to write to.
  if (typeof Request !== 'undefined' && req instanceof Request) return handle(req)

  // Behind Vercel's proxy the original host and scheme are in the forwarded
  // headers. Getting these wrong would not 500 — it would quietly build every
  // absolute URL against the wrong origin.
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost'
  const proto = req.headers['x-forwarded-proto'] || 'https'
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await read(req)

  const response = await handle(new Request(`${proto}://${host}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body,
  }))

  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
}
