#!/usr/bin/env node
// Stub. The real command router replaces this in a later task.
import { loadEnv } from '../lib/env.js'
loadEnv()

import { openDb, closeDb } from '../lib/db.js'

// Commands that reach the database run inside this, so DATABASE_URL=pglite:<path>
// is opened before db() is called and closed again so the process can exit.
export async function withDb(fn) {
  await openDb()
  try { return await fn() } finally { await closeDb() }
}

const USAGE = `community-agent: run community events with an AI agent alongside you

Usage: community-agent <command>

Commands:
  init         set up a new community
  event add    add an event
  import       import registrations
  send         send an email
  status       show where things stand
  setup        configure the platform
  mail:test    send a test email
  key:check    check the signing key
`

const args = process.argv.slice(2)
if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
  console.log(USAGE)
  process.exit(0)
}
console.error(`Unknown command: ${args.join(' ')}\n\n${USAGE}`)
process.exit(2)
