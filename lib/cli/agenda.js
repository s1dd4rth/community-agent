// `community-agent agenda import`: an event's halls, sessions and speakers from
// the config, a CSV, or a Sessionize export. A dry run unless given --commit.
//
// The three sources become the same rows (lib/agenda-import.js) and go through
// the same writer, so "what would change" and "what changed" are one code path.
// Nothing is ever deleted: a session or speaker that a re-import no longer
// names is withdrawn, and named here.
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { readSite } from '../site.js'
import { db } from '../db.js'
import { agendaFromConfig } from '../agenda.js'
import { parseAgendaCsv, parseSessionize, applyAgenda } from '../agenda-import.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl } from './project.js'

const OPTIONS = {
  event: { type: 'string' },
  from: { type: 'string' },
  file: { type: 'string' },
  commit: { type: 'boolean' },
}
const SOURCES = ['config', 'csv', 'sessionize']
const SHOWN = 5
// An empty emailDomains list would switch the typo check off; undefined keeps the built-in list.
const emailDomains = (config) => { const d = readSite(config).site.emailDomains; return d?.length ? d : undefined }

export const USAGE = 'community-agent agenda import --event <slug> --from <config|csv|sessionize> [--file <path>] [--commit]'

export async function run(argv, io) {
  const [verb, ...rest] = argv
  let flags
  try {
    if (verb !== 'import') throw new Error(verb ? `Unknown agenda command "${verb}"` : 'agenda needs a command: import')
    flags = parseFlags(rest, OPTIONS)
    for (const f of ['event', 'from']) if (!flags[f]) throw new Error(`--${f} is required`)
    if (!SOURCES.includes(flags.from)) throw new Error(`--from must be one of ${SOURCES.join(', ')}, got "${flags.from}"`)
    if (flags.from !== 'config' && !flags.file) throw new Error(`--file is required with --from ${flags.from}`)
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await importAgenda(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

async function importAgenda(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  if (!event.modules.agenda) {
    throw new CliError(`The agenda feature is off for ${event.slug}. Turn it on with modules: { agenda: true } on that event in community.config.js.`)
  }

  let parsed
  if (flags.from === 'config') {
    if (!event.agenda || Array.isArray(event.agenda)) {
      throw new CliError(`${event.slug} has no agenda block in community.config.js. Add agenda: { halls, sessions }, or import a CSV or Sessionize file.`)
    }
    try { parsed = { ...agendaFromConfig(event), invalid: [], total: event.agenda.sessions?.length ?? 0, unscheduled: 0 } } catch (e) { throw new CliError(e.message) }
  } else {
    const path = resolve(io.cwd, flags.file)
    if (!existsSync(path)) throw new CliError(`No file at ${path}.`)
    const text = readFileSync(path, 'utf8')
    try {
      parsed = flags.from === 'csv'
        ? parseAgendaCsv(text, event, { domains: emailDomains(config) })
        : parseSessionize(text, event)
    } catch (e) {
      throw new CliError(`${flags.file} could not be read as ${flags.from}: ${e.message}`)
    }
  }

  // Like import: the database is the project's, not wherever this process started.
  const url = projectDatabaseUrl(io.cwd)
  const saved = process.env.DATABASE_URL
  if (url) process.env.DATABASE_URL = url
  try {
    return await withDb(() => work(flags, io, event, parsed))
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  }
}

async function work(flags, io, event, parsed) {
  const speakersOn = !!event.modules.speakers
  const dryRun = !flags.commit
  await requireTables(speakersOn)
  const r = await applyAgenda(event.slug, parsed, { source: flags.from, dryRun, speakers: speakersOn })

  io.out(dryRun
    ? `Dry run for ${event.slug}: ${parsed.total} ${flags.from === 'config' ? 'sessions' : 'rows'} read from ${flags.from}. Nothing was written.`
    : `Imported ${parsed.total} ${flags.from === 'config' ? 'sessions' : 'rows'} from ${flags.from} for ${event.slug}.`)
  line(io, dryRun, 'halls', r.halls)
  line(io, dryRun, 'sessions', r.sessions)
  if (r.speakers) {
    line(io, dryRun, 'speakers', r.speakers)
    io.out(`speaker links: ${r.links} linked across ${parsed.sessions.length} sessions`)
  } else {
    io.out('speakers: not stored (speakers is off)')
  }
  if (parsed.unscheduled) io.out(`${parsed.unscheduled} unscheduled sessions skipped (no room or time)`)
  if (parsed.invalid.length) io.out(`${parsed.invalid.length} of ${parsed.total} rows invalid and skipped:`)
  for (const x of parsed.invalid.slice(0, SHOWN)) io.out(`  row ${x.row}: ${x.reason}`)
  if (parsed.invalid.length > SHOWN) io.out(`  and ${parsed.invalid.length - SHOWN} more`)
  for (const w of parsed.warnings || []) io.out(`warning: ${w}`)
  if (flags.from === 'csv') io.out('Row numbers count data rows from 1, not counting the header.')
  if (dryRun) io.out('Run again with --commit to write them.')
  return 0
}

function line(io, dryRun, table, c) {
  const word = dryRun ? ['would add', 'update', 'unchanged'] : ['added', 'updated', 'unchanged']
  const parts = [`${word[0]} ${c.added} ${table}`, `${word[1]} ${c.updated}`, `${c.unchanged} ${word[2]}`]
  if (c.removed) parts.push(`${dryRun ? 'would withdraw' : 'withdrew'} ${c.removed.length}${c.removed.length ? ` (${c.removed.join(', ')})` : ''}`)
  io.out(`${table}: ${parts.join(', ')}`)
}

// The tables come from `setup`, never from a command that may only be a dry run.
async function requireTables(speakersOn) {
  const need = ['halls', 'sessions', ...(speakersOn ? ['speakers', 'session_speakers'] : [])]
  const have = (await db()`select table_name from information_schema.tables where table_schema = 'public'`).map((r) => r.table_name)
  const missing = need.filter((t) => !have.includes(t))
  if (missing.length) throw new CliError(`The database has no ${missing.join(', ')} table yet. Run \`npm run setup\` first.`)
}
