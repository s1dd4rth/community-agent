// `community-agent people import`: volunteers from a CSV, on file and emailable.
//
// Columns: name, email, role, hall. A dry run unless given --commit. A row with a
// hall gets a crew link for that hall on commit (lib/volunteers.js, which uses
// the same createLink as `crew add`); the link is not printed here, it is what
// `send --template volunteer-welcome` puts in each volunteer's own email.
// A row whose address fails the typo check is left out and named by row number.
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { readSite } from '../site.js'
import { db } from '../db.js'
import { parseVolunteerCsv, applyVolunteers } from '../volunteers.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl } from './project.js'

const OPTIONS = {
  event: { type: 'string' },
  kind: { type: 'string' },
  file: { type: 'string' },
  commit: { type: 'boolean' },
}
const SHOWN = 5
// An empty list would switch the built-in typo list off, so none means undefined.
const emailDomains = (config) => { const d = readSite(config).site.emailDomains; return d?.length ? d : undefined }

export const USAGE = 'community-agent people import --event <slug> --kind volunteer --file <csv> [--commit]   (columns: name, email, role, hall)'

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
    for (const f of ['event', 'kind', 'file']) if (!flags[f]) throw new Error(`--${f} is required`)
    if (flags.kind !== 'volunteer') throw new Error(`--kind must be volunteer, got "${flags.kind}"`)
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await importPeople(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

async function importPeople(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  if (!event.modules.crew) {
    throw new CliError(`The crew feature is off for ${event.slug}. Turn it on with modules: { crew: true } on that event in community.config.js.`)
  }
  const path = resolve(io.cwd, flags.file)
  if (!existsSync(path)) throw new CliError(`No file at ${path}.`)
  let parsed
  try { parsed = parseVolunteerCsv(readFileSync(path, 'utf8'), { domains: emailDomains(config) }) } catch (e) {
    throw new CliError(`${flags.file} could not be read: ${e.message}`)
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
  const dryRun = !flags.commit
  // The tables come from `setup`, never from a command that may only be a dry run.
  const have = (await db()`select table_name from information_schema.tables where table_schema = 'public'`).map((r) => r.table_name)
  const missing = ['volunteers', 'crew_links', 'halls'].filter((t) => !have.includes(t))
  if (missing.length) throw new CliError(`The database has no ${missing.join(', ')} table yet. Run \`npm run setup\` first.`)

  const r = await applyVolunteers(event.slug, parsed.rows, { source: 'csv', dryRun })
  const invalid = [...parsed.invalid, ...r.invalid].sort((a, b) => a.row - b.row)
  io.out(dryRun
    ? `Dry run for ${event.slug}: ${parsed.total} rows read from ${flags.file}. Nothing was written.`
    : `Imported ${parsed.total} rows from ${flags.file} for ${event.slug}.`)
  io.out(`volunteers: ${dryRun ? 'would add' : 'added'} ${r.added}, ${dryRun ? 'update' : 'updated'} ${r.updated}, ${r.unchanged} unchanged`)
  io.out(`crew links: ${dryRun ? 'would mint' : 'minted'} ${r.links} crew links (${r.movedLinks} for moved volunteers)`)
  if (r.reconfirmed) io.out(`${r.reconfirmed} withdrawn volunteer${r.reconfirmed === 1 ? '' : 's'} ${dryRun ? 'would be' : 'were'} re-confirmed`)
  for (const m of r.moved) {
    io.out(`${m.name}: hall ${m.from} → ${m.to}. New link minted; the old link ${m.oldId} still works until you run \`community-agent crew revoke ${m.oldId}\`. `
      + 'Send the new link with `crew list --links` or a new template.')
  }
  for (const name of r.revoked) io.out(`${name}: link revoked by an organiser; not re-issued`)
  if (invalid.length) io.out(`${invalid.length} of ${parsed.total} rows invalid and skipped:`)
  for (const x of invalid.slice(0, SHOWN)) io.out(`  row ${x.row}: ${x.reason}`)
  if (invalid.length > SHOWN) io.out(`  and ${invalid.length - SHOWN} more`)
  io.out('Row numbers count data rows from 1, not counting the header.')
  if (dryRun) io.out('Run again with --commit to write them.')
  return 0
}
