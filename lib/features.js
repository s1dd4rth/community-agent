// The feature catalogue: everything an event can switch on, and which event
// types switch it on by default.
//
// A TYPE IS A PRESET, NOT A KIND OF EVENT. A conference that wants judging
// writes `modules: { teams: true, judging: true }` and gets it; nothing about
// being a conference forbids it. The type only decides where the ticks start,
// so the common case needs no `modules` block at all.
//
// `needs` is the one rule a preset cannot paper over: judging without teams has
// nobody to score, and failing that at startup is cheaper than finding it at
// the expo table. `tables` is what switching a feature on costs the database,
// read when the schema is created so a switched-off feature leaves no trace.

export const TYPES = ['hackathon', 'conference', 'meetup']

const ALL = TYPES
const HACK = ['hackathon']
const CONF = ['conference']

export const FEATURES = [
  { id: 'registration', label: 'Registration', types: ALL, tables: ['registrations'] },
  // Needs nothing: registrations is a table every deployment has. A paid event
  // is registration OFF (no free form on its page) and import ON (the buyers
  // come from the ticketing export).
  { id: 'import', label: 'Import registrations', types: [], tables: [] },
  // Somebody to check in, from the site's form or from an import.
  { id: 'checkin', label: 'Check-in at the door', types: ALL, needsAny: ['registration', 'import'], tables: ['checkins', 'checkin_desks'] },
  // Keyed on the pass (a registration) for any event with people on file, and
  // on a participant code for a hackathon. Needs somebody to ask, not teams.
  { id: 'feedback', label: 'Feedback', types: ALL, needsAny: ['registration', 'import', 'teams'], tables: ['feedback'] },
  { id: 'teams', label: 'Teams', types: HACK, tables: ['teams', 'participants', 'team_events'] },
  { id: 'proposals', label: 'Proposals', types: HACK, needs: ['teams'], tables: ['proposals'] },
  { id: 'review', label: 'Proposal review', types: HACK, needs: ['proposals'], tables: ['reviews'] },
  { id: 'repos', label: 'Team repositories', types: HACK, needs: ['teams'], tables: ['repos', 'repo_access'] },
  { id: 'judging', label: 'Judging', types: HACK, needs: ['teams'], tables: ['judges', 'scores'] },
  { id: 'scanKinds', label: 'Badge scanning', types: HACK, needs: ['teams'], tables: ['stations', 'scans', 'scan_rejects', 'presence_log'] },
  { id: 'milestones', label: 'Milestones', types: HACK, needs: ['repos'], tables: [] },
  { id: 'mentorNotes', label: 'Mentor notes', types: HACK, needs: ['teams'], tables: ['mentor_notes'] },
  // Pre-ticked nowhere: it sends a model's opinion to a team, and that is a
  // decision somebody makes on purpose.
  { id: 'coach', label: 'Proposal coach', types: [], needs: ['proposals'], tables: ['coach_reviews'] },
  { id: 'print', label: 'Badges, table cards and certificates', types: HACK, needs: ['teams'], tables: [] },
  // The conference day: halls and sessions, then everything that hangs off a
  // session. Pre-ticked for a conference only.
  { id: 'agenda', label: 'Agenda (halls and sessions)', types: CONF, tables: ['halls', 'sessions'] },
  { id: 'talkCheckin', label: 'Check-in to a talk', types: CONF, needs: ['agenda'], needsAny: ['registration', 'import'], tables: ['talk_scans', 'session_live'] },
  { id: 'ratings', label: 'Talk ratings', types: CONF, needs: ['talkCheckin'], tables: ['talk_ratings'] },
  { id: 'missedScans', label: 'Missed scans', types: CONF, needs: ['talkCheckin'], tables: ['missed_scans'] },
  { id: 'speakers', label: 'Speakers', types: CONF, needs: ['agenda'], tables: ['speakers', 'session_speakers'] },
  { id: 'crew', label: 'Hall crew and volunteers', types: CONF, needs: ['agenda'], tables: ['volunteers', 'crew_links', 'crew_log'] },
  // Computed from check-ins and talk scans; sends are recorded in mail_sends.
  { id: 'certificates', label: 'Certificates', types: CONF, needsAny: ['checkin', 'talkCheckin'], tables: [] },
  // The badge and album links in post-event emails (events[i].badges, .album).
  // Pre-ticked nowhere: the links live in config, so it has no tables.
  { id: 'badges', label: 'Badge and album links in emails', types: [], tables: [] },
]

const byId = new Map(FEATURES.map((f) => [f.id, f]))

/** The features a type switches on by default, every feature named. */
export function presetModules(type) {
  if (!TYPES.includes(type)) throw new Error(`Unknown event type "${type}". Types: ${TYPES.join(', ')}`)
  return Object.fromEntries(FEATURES.map((f) => [f.id, f.types.includes(type)]))
}

/**
 * The preset, then the event's own overrides on top.
 *
 * Throws on an override naming a feature that does not exist (a typo would
 * otherwise be a feature silently left off) and on a dependency left unmet.
 */
export function resolveModules(type, overrides = {}) {
  const modules = presetModules(type)
  if (overrides != null && (typeof overrides !== 'object' || Array.isArray(overrides))) {
    throw new Error('modules: expected an object like { checkin: true }')
  }
  for (const [id, on] of Object.entries(overrides || {})) {
    if (!byId.has(id)) throw new Error(`modules.${id} is not a feature. Features: ${FEATURES.map((f) => f.id).join(', ')}`)
    // "yes", 1 or "false" used to become false (or, for "false", nothing at
    // all to notice): a feature silently off, or a string that reads as on.
    if (typeof on !== 'boolean') throw new Error(`modules.${id}: expected true or false, got ${JSON.stringify(on)}`)
    modules[id] = on
  }
  for (const f of FEATURES) {
    if (!modules[f.id]) continue
    for (const dep of f.needs || []) {
      if (!modules[dep]) throw new Error(`modules.${f.id} needs ${dep}`)
    }
    if (f.needsAny && !f.needsAny.some((dep) => modules[dep])) {
      throw new Error(`modules.${f.id} needs ${f.needsAny.join(' or ')}`)
    }
  }
  return modules
}
