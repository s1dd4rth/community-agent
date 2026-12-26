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
import { listEvents } from '../lib/events.js'
import { syncAgendas } from '../lib/agenda.js'
import { openDb, closeDb } from '../lib/db.js'

await openDb()
const config = await loadConfig()
const tables = await ensureForConfig(config)
console.log(`schema ready: ${tables.join(', ')}`)
for (const line of await syncAgendas(listEvents(config))) console.log(line)
await closeDb()
