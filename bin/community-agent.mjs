#!/usr/bin/env node
// community-agent <command>. The commands live in lib/cli; this loads .env and
// hands over.
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadEnv } from '../lib/env.js'
loadEnv()

import { main } from '../lib/cli/index.js'

// Commands that reach the database run inside this, so DATABASE_URL=pglite:<path>
// is opened before db() is called and closed again (in a finally) so the
// process can exit.
export { withDb } from '../lib/cli/index.js'

// Run only when executed, not when imported for withDb. Compared through
// realpath because `npx community-agent` runs this through a symlink.
const self = fileURLToPath(import.meta.url)
let invoked = ''
try { invoked = realpathSync(process.argv[1] || '') } catch { /* imported, not run */ }
if (invoked === realpathSync(self)) {
  process.exitCode = await main(process.argv.slice(2))
}
