// `community-agent crew add | list | revoke`: the links hall crews open on their phones.
//
// `add` prints the link once, to this terminal, and sends it nowhere. `list` shows id, role, scope,
// label and status but not the link (a list gets pasted around; the signature can be re-derived,
// and `--links` prints them when asked). `revoke` stops a link at once. Nothing is deleted.
import { resolve } from 'node:path'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { db } from '../db.js'
import { createLink, listLinks, revokeLink, linkUrl, ROLES } from '../crew.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl } from './project.js'

const OPTIONS = {
  event: { type: 'string' },
  role: { type: 'string' },
  hall: { type: 'string' },
  label: { type: 'string' },
  links: { type: 'boolean' },
}

export const USAGE = `community-agent crew add --event <slug> --role <hall|control> [--hall <key>] --label <label>
  community-agent crew list [--event <slug>] [--links]
  community-agent crew revoke <id>`

const wrap = (verb, work) => async (argv, io) => {
  let flags
  let rest
  try {
    const id = verb === 'revoke' && argv[0] && !argv[0].startsWith('--') ? argv[0] : null
    flags = parseFlags(id ? argv.slice(1) : argv, OPTIONS)
    rest = id ? [id] : []
    if (verb === 'add') {
      for (const f of ['event', 'role', 'label']) if (!flags[f]) throw new Error(`--${f} is required`)
      if (!ROLES.includes(flags.role)) throw new Error(`--role must be one of ${ROLES.join(', ')}, got "${flags.role}"`)
      if (flags.role === 'hall' && !flags.hall) throw new Error('--hall is required for a hall link')
    }
    if (verb === 'revoke' && !rest[0]) throw new Error('revoke needs a link id')
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    const url = projectDatabaseUrl(io.cwd)
    const saved = process.env.DATABASE_URL
    if (url) process.env.DATABASE_URL = url
    try {
      return await withDb(() => work(flags, rest, io))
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

async function readEvent(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  if (!event.modules.crew) {
    throw new CliError(`The crew feature is off for ${event.slug}. Turn it on with modules: { crew: true } on that event in community.config.js.`)
  }
  return { config, event }
}

// The tables come from `setup`, never from this command.
async function requireTable() {
  const have = (await db()`select table_name from information_schema.tables where table_schema = 'public' and table_name = 'crew_links'`)
  if (!have.length) throw new CliError('The database has no crew_links table yet. Run `npm run setup` first.')
}

export const add = wrap('add', async (flags, _rest, io) => {
  const { config, event } = await readEvent(flags, io)
  const siteUrl = config.site?.url
  if (!siteUrl) throw new CliError('site.url is not set in community.config.js, so there is no address to put in the link.')
  await requireTable()
  if (flags.role === 'hall') {
    const hall = (await db()`select 1 from halls where event_slug = ${event.slug} and key = ${flags.hall}`)
    if (!hall.length) throw new CliError(`${event.slug} has no hall "${flags.hall}". Import the agenda first (community-agent agenda import).`)
  }
  const link = await createLink({ eventSlug: event.slug, role: flags.role, scope: flags.hall, label: flags.label })
  io.out(`${link.role} link for ${event.slug} (${link.scope}), "${link.label}":`)
  io.out(linkUrl(siteUrl, link.id))
  io.out('This is the only time it is printed unless you run `crew list --links`. Send it to one person.')
  return 0
})

export const list = wrap('list', async (flags, _rest, io) => {
  await requireTable()
  const rows = await listLinks(flags.event || null)
  if (!rows.length) { io.out('No crew links.'); return 0 }
  let siteUrl = null
  if (flags.links) {
    try { siteUrl = (await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE))).site?.url } catch (e) { throw new CliError(e.message) }
  }
  for (const r of rows) {
    const status = r.revoked_at ? 'revoked' : 'active'
    io.out([r.id, r.event_slug, r.role, r.scope, r.label ?? '', status].join('  '))
    if (flags.links && !r.revoked_at) io.out(`  ${linkUrl(siteUrl, r.id)}`)
  }
  return 0
})

export const revoke = wrap('revoke', async (_flags, rest, io) => {
  await requireTable()
  if (!await revokeLink(rest[0])) throw new CliError(`No live crew link ${rest[0]}.`)
  io.out(`Revoked ${rest[0]}.`)
  return 0
})
