// `community-agent import`: buyers from a ticketing tool's CSV export become
// registrations for one event. A dry run unless given --commit.
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { readSite } from '../site.js'
import { parseCsv } from '../csv.js'
import { planImport, applyImport } from '../import.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl } from './project.js'

const OPTIONS = {
  event: { type: 'string' },
  csv: { type: 'string' },
  map: { type: 'string' },
  commit: { type: 'boolean' },
}

export const USAGE = 'community-agent import --event <slug> --csv <file> --map <ticket9|konfhub|luma|eventbrite|razorpay|path.json> [--commit]'

const MAPPINGS = fileURLToPath(new URL('../../docs/import-mappings/', import.meta.url))
const SHOWN = 5

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
    for (const f of ['event', 'csv', 'map']) if (!flags[f]) throw new Error(`--${f} is required`)
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await importCsv(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

function loadMapping(spec, cwd) {
  const named = /^[a-z0-9]+$/.test(spec) ? resolve(MAPPINGS, `${spec}.json`) : null
  const path = named && existsSync(named) ? named : resolve(cwd, spec)
  if (!existsSync(path)) throw new CliError(`No mapping "${spec}". Use one of the named mappings (ticket9, konfhub, luma, eventbrite, razorpay) or a path to a .json file.`)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    throw new CliError(`The mapping ${spec} is not valid JSON: ${e.message}`)
  }
}

async function importCsv(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  if (!event.modules.import) {
    throw new CliError(`The import feature is off for ${event.slug}. Turn it on with modules: { import: true } on that event in community.config.js.`)
  }

  const mapping = loadMapping(flags.map, io.cwd)
  const csvPath = resolve(io.cwd, flags.csv)
  if (!existsSync(csvPath)) throw new CliError(`No file at ${csvPath}.`)
  const rows = parseCsv(readFileSync(csvPath, 'utf8'))
  const domains = readSite(config).site.emailDomains || []

  // Like init: the database is the project's, not wherever this process started.
  const url = projectDatabaseUrl(io.cwd)
  const saved = process.env.DATABASE_URL
  if (url) process.env.DATABASE_URL = url
  try {
    return await withDb(() => work(flags, io, { event, mapping, rows, domains }))
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  }
}

async function work(flags, io, { event, mapping, rows, domains }) {
  {
    let plan
    try {
      plan = await planImport({ eventSlug: event.slug, rows, mapping, domains })
    } catch (e) {
      throw new CliError(e.message)
    }
    if (mapping._unverified === true) {
      io.out(`This mapping has not been checked against a real ${mapping.source} export; compare its columns with your file first.`)
    }
    const typoLine = plan.typos.length
      ? `${plan.typos.length} of ${plan.total} addresses look mistyped. They are added as typed; fix them in the export or the database if you want them corrected.`
      : null

    if (flags.commit) {
      const { added } = await applyImport(plan)
      io.out(`Added ${added} of ${plan.total} rows. Already imported ${plan.already + plan.add.length - added}. Skipped ${plan.invalid.length} invalid.`)
      if (typoLine) io.out(typoLine)
      return 0
    }

    io.out(`Dry run for ${event.slug}: ${plan.total} rows read (source ${plan.source}). Nothing was written.`)
    for (const c of plan.collisions) {
      io.out(`Warning: the headers ${c.headers.map((h) => `"${h}"`).join(' and ')} read as the same column ("${c.key}"), `
        + `so only "${c.headers[c.headers.length - 1]}" is used. Rename one in the export if both matter.`)
    }
    io.out(`${plan.add.length} of ${plan.total} would be added, ${plan.already} of ${plan.total} already imported, ${plan.invalid.length} of ${plan.total} invalid.`)
    list(io, 'Invalid', plan.invalid, (r) => `row ${r.row}: ${r.reason}${r.email ? ` (${r.email})` : ''}`)
    if (typoLine) io.out(typoLine)
    list(io, 'Possible typos', plan.typos, (r) => `row ${r.row}: ${r.email}, did you mean ${r.suggestion}?`)
    io.out('Row numbers count data rows from 1, not counting the header.')
    io.out('Run again with --commit to add them.')
    return 0
  }
}

function list(io, title, items, line) {
  if (!items.length) return
  io.out(`${title}:`)
  for (const r of items.slice(0, SHOWN)) io.out(`  ${line(r)}`)
  if (items.length > SHOWN) io.out(`  and ${items.length - SHOWN} more`)
}
