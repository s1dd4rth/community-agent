// `community-agent missed --event <slug> [--accept <id> | --decline <id>]`: the scans attendees
// say the system missed. With no verb it lists the open reports; --accept and --decline decide ONE.
//
// There is no "accept all" on purpose: each report is read against its talk and its note, so a
// button pressed in bulk cannot hand out attendance nobody looked at. The list shows the report
// id, the talk, the hall, in or out, when it was reported and the attendee's note. It never shows
// a name or an email: the organiser decides from the talk and the note. The tables come from
// `setup`, never from this command.
import { resolve } from 'node:path'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { db } from '../db.js'
import { listOpen, decide } from '../missed.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl } from './project.js'

const OPTIONS = {
  event: { type: 'string' },
  accept: { type: 'string' },
  decline: { type: 'string' },
  'accept-all': { type: 'boolean' },
}

export const USAGE = 'community-agent missed --event <slug> [--accept <id> | --decline <id>]'

const when = (ms, tz) => new Date(ms).toLocaleString('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
    if (flags['accept-all']) {
      throw new Error('--accept-all is not offered. Each report is looked at on its own, from the talk and the note, so attendance is never handed out in bulk. Decide them one at a time with --accept <id> or --decline <id>.')
    }
    if (!flags.event) throw new Error('--event is required')
    if (flags.accept && flags.decline) throw new Error('give --accept or --decline, not both: one report at a time')
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    const url = projectDatabaseUrl(io.cwd)
    const saved = process.env.DATABASE_URL
    if (url) process.env.DATABASE_URL = url
    try {
      return await withDb(() => work(flags, io))
    } finally {
      if (saved === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = saved
    }
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

async function work(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  if (!event.modules.missedScans) {
    throw new CliError(`The missedScans feature is off for ${event.slug}. Turn it on with modules: { missedScans: true } on that event in community.config.js.`)
  }
  const have = await db()`select table_name from information_schema.tables where table_schema = 'public' and table_name = 'missed_scans'`
  if (!have.length) throw new CliError('The database has no missed_scans table yet. Run `npm run setup` first.')
  const tz = event.timezone ?? config.timezone ?? 'UTC'

  const id = flags.accept || flags.decline
  if (id) {
    const decision = flags.accept ? 'accepted' : 'declined'
    let out
    try { out = await decide(id, decision, 'cli', { eventSlug: event.slug }) } catch (e) {
      if (e.code === 'no_session') throw new CliError(`Report ${id} is for a talk that is no longer on the agenda, so it cannot be accepted. It stays open.`)
      throw e
    }
    if (!out) throw new CliError(`No report ${id} for ${event.slug}.`)
    io.out(out.first ? `${out.decision} ${out.id}` : `already decided: ${out.decision} on ${when(out.decided_at, tz)}`)
    return 0
  }

  const { open, reported, reports } = await listOpen(event.slug)
  io.out(`${open} open of ${reported} reported`)
  for (const r of reports) {
    io.out([r.id, r.title, r.hall, r.action, when(r.reported_at, tz), r.note ?? ''].join('  ').trimEnd())
  }
  return 0
}
