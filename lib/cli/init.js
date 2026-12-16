// `community-agent init`: from a clone to a config, an .env and a database
// with the tables the first event needs.
//
// Anything not given as a flag is asked. `--yes` takes every default and never
// asks, so an agent can run it. Re-running it adds an event and keeps the rest:
// hand edits to the config, keys already in .env, and every row in the database
// (ensureForConfig creates tables and never drops one).
import { join } from 'node:path'
import { validate } from '../config.js'
import { connectPostgres } from './io.js'
import {
  readConfigFile, writeConfig, backupConfig, readEnvFile, addEnvKeys, newSecret, isSet,
} from './write-config.js'
import {
  CliError, CONFIG_FILE, parseFlags, LOCAL_DATABASE_URL, asker, askType, askEvent,
  projectDatabaseUrl, makeTables, scrub, nextSteps, overrideWarning,
} from './project.js'

const OPTIONS = {
  type: { type: 'string' },
  community: { type: 'string' },
  slug: { type: 'string' },
  title: { type: 'string' },
  start: { type: 'string' },
  end: { type: 'string' },
  timezone: { type: 'string' },
  venue: { type: 'string' },
  features: { type: 'string' },
  where: { type: 'string' },
  'database-url': { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
}

export const USAGE = `community-agent init [--yes] [--type conference|hackathon|meetup] [--community <name>]
  [--title <title>] [--slug <slug>] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--timezone <IANA>]
  [--venue <venue>] [--features a,b,-c] [--where local|neon] [--database-url <postgres://…>]`

const NEON_STEPS = [
  'To use a hosted database on Neon:',
  '  1. Sign up at https://neon.tech and create a project.',
  '  2. Copy its connection string from the Connect panel. It starts postgres://.',
  '  3. Run init again with --where neon --database-url \'<that string>\'.',
  'Or keep the data on this laptop for now: --where local.',
]

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await init(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

// Where the data lives, when .env does not already say. Checked before
// anything is written: a URL that does not answer is reported, with how to get
// one that does, and nothing is saved.
async function askDatabase(io, flags) {
  const given = flags['database-url']
  let where = flags.where
  if (where === undefined) {
    if (given !== undefined) where = 'neon'
    else if (flags.yes) where = 'local'
    else {
      const pick = await io.ask('Where should the data live?', {
        choices: ['On this laptop', 'Neon (hosted Postgres)'], default: 'On this laptop',
      })
      where = pick.startsWith('Neon') ? 'neon' : 'local'
    }
  }
  if (where === 'local') {
    if (given !== undefined) throw new CliError('--database-url is for --where neon; --where local needs no URL.', 2)
    return LOCAL_DATABASE_URL
  }
  if (where !== 'neon') throw new CliError(`--where must be local or neon, not "${where}".`, 2)

  let url = given
  if (url === undefined) {
    if (flags.yes) throw new CliError('--where neon needs --database-url when --yes is given.', 2)
    url = await asker(io, flags)('database-url', 'Paste the Neon connection string (postgres://…)')
  }
  url = String(url).trim()
  if (!/^postgres(ql)?:\/\//.test(url)) {
    io.err('That is not a Postgres connection string: it should start postgres://.')
    NEON_STEPS.forEach((l) => io.err(l))
    throw new CliError('Nothing was written.')
  }
  try {
    await (io.connect || connectPostgres)(url)
  } catch (e) {
    // The URL carries the password; an error that quotes it must not.
    io.err(scrub(`The database did not answer: ${e?.message || e}`, url))
    NEON_STEPS.forEach((l) => io.err(l))
    throw new CliError('Nothing was written.')
  }
  return url
}

async function init(flags, io) {
  const path = join(io.cwd, CONFIG_FILE)
  const envPath = join(io.cwd, '.env')
  const existing = await readConfigFile(path)
  // A copy, so a failure part-way leaves the loaded object as it was read.
  const config = existing ? JSON.parse(JSON.stringify(existing.config)) : null

  const type = await askType(io, flags)
  const current = config?.site?.name
  // On a re-run under --yes the community's name is left alone unless named.
  const community = current && flags.yes && flags.community === undefined
    ? current
    : await asker(io, flags)('community', 'What is the community called?', { default: current || 'My Community' })
  if (!community) throw new CliError('The community needs a name: --community "<name>".', 2)

  const { event, timezone, placeholders } = await askEvent(io, flags, { config, community, type })

  let databaseUrl = null
  if (isSet('DATABASE_URL', process.env.DATABASE_URL) || isSet('DATABASE_URL', readEnvFile(envPath).DATABASE_URL)) {
    if (flags.where !== undefined || flags['database-url'] !== undefined) {
      io.out('DATABASE_URL is already set, so it was left as it is. Edit .env to change it.')
    }
  } else {
    databaseUrl = await askDatabase(io, flags)
  }

  const next = config || {
    timezone,
    site: { name: community, url: `http://localhost:${process.env.PORT || 3000}` },
    events: [],
    mail: { from: `${community} <hello@example.org>`, provider: 'console' },
  }
  if (config && community !== current) next.site = { ...(next.site || {}), name: community }
  next.events = [...(Array.isArray(next.events) ? next.events : []), event]
  try {
    validate(next)
  } catch (e) {
    throw new CliError(`${e.message}Nothing was written.`)
  }

  if (existing && !existing.plain) {
    const backup = backupConfig(path)
    io.out(`Your previous ${CONFIG_FILE}, comments and all, is kept as ${backup.slice(io.cwd.length + 1)}.`)
  }
  writeConfig(next, path)
  io.out(`${existing ? 'Updated' : 'Wrote'} ${CONFIG_FILE}: ${next.events.length} event${next.events.length === 1 ? '' : 's'}, `
    + `${event.slug} added.`)

  const added = addEnvKeys(envPath, {
    ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
    ADMIN_TOKEN: newSecret(),
    BADGE_SECRET: newSecret(),
    UNSUBSCRIBE_SECRET: newSecret(),
    // Not MAIL_PROVIDER: the config already says console, and an .env value
    // would outrank mail.provider for good, so switching the config to a real
    // provider would still print instead of sending.
  })
  io.out(added.length ? `.env: added ${added.join(', ')}.` : '.env: every key was already there; nothing changed.')
  overrideWarning(io)

  if (!await makeTables(io, next, projectDatabaseUrl(io.cwd),
    'The config and .env are written, but the tables were not created')) return 1

  nextSteps(io, { event, placeholders, firstRun: !existing })
  return 0
}
