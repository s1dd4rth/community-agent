// `community-agent event add`: the same questions as init, minus the community
// and the database, and one more event at the end of `events`.
//
// A slug that is already taken is refused before anything is written: the slug
// is the event's address and its key in every table, so two events sharing one
// would share their registrations.
import { join } from 'node:path'
import { validate } from '../config.js'
import { readConfigFile, writeConfig, backupConfig } from './write-config.js'
import {
  CliError, CONFIG_FILE, parseFlags, askType, askEvent, projectDatabaseUrl, ensureTables, nextSteps, overrideWarning,
} from './project.js'

const OPTIONS = {
  type: { type: 'string' },
  slug: { type: 'string' },
  title: { type: 'string' },
  start: { type: 'string' },
  end: { type: 'string' },
  timezone: { type: 'string' },
  venue: { type: 'string' },
  features: { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
}

export const USAGE = `community-agent event add [--yes] [--type conference|hackathon|meetup] [--title <title>]
  [--slug <slug>] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--timezone <IANA>] [--venue <venue>]
  [--features a,b,-c]`

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await add(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

async function add(flags, io) {
  const path = join(io.cwd, CONFIG_FILE)
  const existing = await readConfigFile(path)
  if (!existing) throw new CliError(`There is no ${CONFIG_FILE} here. Run \`community-agent init\` first.`)
  const config = JSON.parse(JSON.stringify(existing.config))

  const type = await askType(io, flags)
  const community = config.site?.name || 'Our'
  const { event, placeholders } = await askEvent(io, flags, { config, community, type })

  config.events = [...(Array.isArray(config.events) ? config.events : []), event]
  try {
    validate(config)
  } catch (e) {
    throw new CliError(`${e.message}Nothing was written.`)
  }

  if (!existing.plain) {
    const backup = backupConfig(path)
    io.out(`Your previous ${CONFIG_FILE}, comments and all, is kept as ${backup.slice(io.cwd.length + 1)}.`)
  }
  writeConfig(config, path)
  io.out(`Added ${event.slug} to ${CONFIG_FILE}: ${config.events.length} events.`)
  overrideWarning(io)

  const url = projectDatabaseUrl(io.cwd)
  if (!url) {
    io.out('No DATABASE_URL yet, so no tables were made. Set one in .env, then run `npm run setup`.')
  } else {
    try {
      const tables = await ensureTables(config, url)
      io.out(`Database ready: ${tables.length} tables.`)
    } catch (e) {
      io.err(`The event is added, but the tables were not created: ${e.message}`)
      io.err('Fix that, then run `npm run setup`.')
      return 1
    }
  }

  nextSteps(io, { event, placeholders, firstRun: false })
  return 0
}
