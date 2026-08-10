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

const config = await loadConfig()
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
  console.log(`${config.event.name}`)
  console.log(`  scanner   http://localhost:${port}/scan`)
  console.log(`  api       http://localhost:${port}/api/ops`)
})
