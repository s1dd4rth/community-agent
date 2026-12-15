// Creates every table the platform needs. Run once, from a terminal.
//
// Never from a request path: an `alter table … if not exists` was measured at
// ~6.3 seconds against Neon in production, sitting on the badge-scanning path,
// with four hundred people queuing.
import { loadEnv } from '../lib/env.js'
loadEnv()

import { loadConfig } from '../lib/config.js'
import { enabledAnywhere } from '../lib/events.js'
import { ensureSchema, ensureScanSchema, ensureJudgingSchema, ensureModuleSchema, ensureFeedbackSchema } from '../lib/schema.js'
import { ensureMailModel } from '../lib/mail/sends.js'

const config = await loadConfig()
// A module's tables exist when any event switches it on.
const on = (id) => enabledAnywhere(config, id)
await ensureSchema()
await ensureScanSchema()
await ensureJudgingSchema()
await ensureModuleSchema({ mentorNotes: on('mentorNotes'), coach: on('coach') })
if (on('feedback')) await ensureFeedbackSchema()
await ensureMailModel()
console.log('schema ready: registrations, participants, teams, team_events, proposals, reviews, repos, repo_access, stations, scans, scan_rejects, presence_log, judges, scores, checkins, checkin_desks, mail_sends'
  + (on('feedback') ? ', feedback' : '')
  + (on('mentorNotes') ? ', mentor_notes' : '')
  + (on('coach') ? ', coach_reviews' : ''))
