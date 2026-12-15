#!/usr/bin/env node
// Self-hosting entry point. `node server.mjs` and it works.
//
// Uses Node's own http server and the Request/Response the router speaks, so
// the same handler runs unchanged on Vercel, Cloudflare or Deno — nothing here
// is specific to how it is being served.
import { loadEnv } from './lib/env.js'
loadEnv()

import { createServer } from 'node:http'
import { handle } from './lib/http/app.js'
import { loadConfig } from './lib/config.js'
import { isBuilt } from './lib/http/spa.js'
import { demoOn } from './lib/demo-mode.js'

// A demo on a fresh clone has no community.config.js yet; it shows the
// committed example rather than stopping on "No config". It has no .env
// either, and the tour prints an admin token and links signed with
// BADGE_SECRET — so the demo supplies both, or the token it prints is refused
// and every signed link it offers is "invalid". In-memory, demo only.
if (demoOn()) {
  const { DEMO_ADMIN_TOKEN } = await import('./lib/demo.js')
  process.env.ADMIN_TOKEN ||= DEMO_ADMIN_TOKEN
  process.env.BADGE_SECRET ||= 'demo-badge-secret-do-not-reuse'
  const { demoConfig } = await import('./lib/demo.js')
  const example = demoConfig()
  if (example) {
    process.env.COMMUNITY_CONFIG = example
    console.log('  demo mode — no community.config.js here, so showing community.config.example.js')
  }
}

const config = await loadConfig()

// Demo mode boots HERE, before the first request, and not lazily inside the
// demo routes where it started out.
//
// Lazily was wrong in a way that hid itself: `startDemo()` installs the
// in-memory database, and only `/`, `/demo` and `/api/demo/state` called it. So
// the demo worked perfectly if you opened the landing page first and 500'd with
// "DATABASE_URL is not set" if you called any other endpoint before it. Every
// hand-check happened to visit `/` first, so it looked fine for a week. Adding
// the phase-1 routes is what surfaced it.
if (demoOn()) {
  const { startDemo } = await import('./lib/demo.js')
  const { credentials } = await startDemo()
  console.log('  demo mode — invented events, reset when this process stops')
  if (credentials.station) console.log(`  station   ${credentials.station.token}`)
  if (credentials.judge) console.log(`  judge     ${credentials.judge.code}`)
}

// DATABASE_URL=pglite:<path> needs opening once, before the first request. A no-op
// for Neon and in demo mode, which has already installed its own database.
if (process.env.DATABASE_URL) {
  const { openDb } = await import('./lib/db.js')
  await openDb()
}

const port = Number(process.env.PORT) || 3000

if (!process.env.ADMIN_TOKEN) {
  console.warn('! ADMIN_TOKEN is not set — admin endpoints will refuse everything.')
}
if (!process.env.BADGE_SECRET) {
  console.warn('! BADGE_SECRET is not set — badges cannot be signed or verified.')
}

createServer(async (req, res) => {
  const url = `http://${req.headers.host || 'localhost'}${req.url}`
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined
    : await new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))) })
  const response = await handle(new Request(url, { method: req.method, headers: req.headers, body }))
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
}).listen(port, () => {
  const n = config.events?.length ?? 0
  console.log(`${config.site.name} — ${n} event${n === 1 ? '' : 's'}`)
  // Only print the scanner if it can actually be served. It is a build artefact
  // now, and a start-up banner offering a URL that answers 501 is the same
  // class of thing as a send that reports success it did not achieve.
  if (isBuilt()) {
    console.log(`  scanner   http://localhost:${port}/scan`)
    console.log(`  web       http://localhost:${port}/`)
  } else {
    console.log('  web app not built — run `npm run build`. /scan and / will 501 until then.')
  }
  console.log(`  api       http://localhost:${port}/api/ops`)
})
