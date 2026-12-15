// Creates the tables this config's events need. Run once, from a terminal, and
// again after switching a feature on.
//
// Never from a request path: an `alter table … if not exists` was measured at
// ~6.3 seconds against Neon in production, sitting on the badge-scanning path,
// with four hundred people queuing.
//
// A feature no event switches on gets no tables. Switching one off later drops
// nothing — see ensureForConfig in lib/schema.js.
import { loadEnv } from '../lib/env.js'
loadEnv()

import { loadConfig } from '../lib/config.js'
import { ensureForConfig } from '../lib/schema.js'
import { openDb, closeDb } from '../lib/db.js'

await openDb()
const tables = await ensureForConfig(await loadConfig())
console.log(`schema ready: ${tables.join(', ')}`)
await closeDb()
