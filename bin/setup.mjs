// Creates every table the platform needs. Run once, from a terminal.
//
// Never from a request path: an `alter table … if not exists` was measured at
// ~6.3 seconds against Neon in production, sitting on the badge-scanning path,
// with four hundred people queuing.
import { loadConfig } from '../lib/config.js'
import { ensureSchema, ensureScanSchema, ensureJudgingSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'

await loadConfig()
await ensureSchema()
await ensureScanSchema()
await ensureJudgingSchema()
await ensureMailModel()
console.log('schema ready: registrations, participants, teams, team_events, proposals, reviews, repos, repo_access, stations, scans, scan_rejects, presence_log, judges, scores, mail_sends')
