#!/usr/bin/env node
// Does the key on this machine match the one the server verifies with?
//
//   node bin/check-signing-key.mjs [https://your-site]
//
// THE FAILURE THIS EXISTS TO CATCH IS SILENT. A sender holding a different
// BADGE_SECRET from the server signs happily: every link is well formed, every
// signature is the right length, nothing throws, and every single link is
// rejected when somebody clicks it. No local check can see it, because locally
// nothing is wrong.
//
// So both ends publish a FINGERPRINT — an HMAC of a fixed string, truncated.
// It reveals nothing about the key and cannot be replayed as one; its only use
// is this comparison. Neither side ever sends the secret anywhere, and neither
// does this script.
import { loadEnv } from '../lib/env.js'
loadEnv()

import { keyFingerprint, isConfigured } from '../lib/badges.js'
import { loadSiteConfig } from '../lib/config.js'

const cfg = await loadSiteConfig().catch(() => null)
const base = process.argv.slice(2).find((a) => !a.startsWith('--'))
  || cfg?.site?.url
if (!base) {
  console.error('No site URL. Pass one, or set site.url in the config.')
  process.exit(1)
}

if (!isConfigured()) {
  console.error('\n  BADGE_SECRET is not set here, or is under 16 characters.')
  console.error('  Put it in .env.local. It must be the SAME value the server holds.')
  console.error('  Nothing signed with a different one will verify.\n')
  process.exit(1)
}

const local = keyFingerprint()
let remote = null
try {
  const r = await fetch(`${String(base).replace(/\/+$/, '')}/api/signing-key`)
  const d = await r.json()
  remote = d?.configured ? d.fingerprint : null
  if (!d?.configured) console.error(`  The server at ${base} has no signing key set.`)
} catch (e) {
  console.error(`  Could not reach ${base}: ${e.message}`)
  process.exit(1)
}

console.log(`\n  here   ${local}`)
console.log(`  server ${remote ?? '(none)'}`)

if (remote && local === remote) {
  console.log('\n  MATCH. Links signed on this machine will verify on the server.\n')
  process.exit(0)
}
console.error('\n  MISMATCH. Do not send anything.')
console.error('  Links signed here would be rejected by the server, and they would look')
console.error('  perfectly valid to everybody who clicked one. Fix the value in .env.local')
console.error('  before sending, not afterwards.\n')
process.exit(1)
