// Creates the tables this phase needs. Run once, from a terminal, never from a
// request path.
import { ensureMailModel } from '../lib/mail/sends.js'
import { loadConfig } from '../lib/config.js'
await loadConfig()
await ensureMailModel()
console.log('mail_sends ready')
