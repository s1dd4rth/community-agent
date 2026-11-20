// Creates every table the platform needs. Run once, from a terminal.
//
// Never from a request path: an `alter table … if not exists` was measured at
// ~6.3 seconds against Neon in production, sitting on the badge-scanning path,
// with four hundred people queuing.
import { loadEnv } from '../lib/env.js'
loadEnv()

import { loadConfig } from '../lib/config.js'
import { ensureSchema, ensureScanSchema, ensureJudgingSchema, ensureModuleSchema, ensureFeedbackSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'

const config = await loadConfig()
await ensureSchema()
await ensureScanSchema()
await ensureJudgingSchema()
await ensureModuleSchema(config.modules || {})
if (config.modules?.feedback !== false) await ensureFeedbackSchema()
await ensureMailModel()
console.log('schema ready: registrations, participants, teams, team_events, proposals, reviews, repos, repo_access, stations, scans, scan_rejects, presence_log, judges, scores, checkins, checkin_desks, mail_sends'
  + (config.modules?.mentorNotes ? ', mentor_notes' : '')
  + (config.modules?.coach ? ', coach_reviews' : ''))
