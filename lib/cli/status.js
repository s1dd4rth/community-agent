// `community-agent status`: the figures for each event, every one with the
// number it is out of. "312 checked in" says little; "312 of 401" says whether
// to worry. Read-only: it counts, and writes nothing.
//
// R counts PASSES: confirmed registrations for the event, one per ticket, so a
// buyer with three tickets is three, possibly under one email. Checked in is
// out of R. Mail goes to ADDRESSES: E is the distinct lower(email) among those
// same confirmed registrations, which is exactly who `send --to registered`
// reaches, so "Sent" is out of E. Other statuses (pending, waitlisted) are not
// counted, and the output says so.
// A feature that is off for an event gets no line, and its table is never
// queried: the table does not exist there.
import { resolve } from 'node:path'
import { readConfigModule } from '../config.js'
import { getEvent, listEvents } from '../events.js'
import { db } from '../db.js'
import { feedbackKinds } from '../feedback.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl } from './project.js'

const OPTIONS = {
  event: { type: 'string' },
  json: { type: 'boolean' },
}

export const USAGE = 'community-agent status [--event <slug>] [--json]'

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await status(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

/** Today's date in `timezone`, as YYYY-MM-DD. */
const todayIn = (timezone) => new Date().toLocaleDateString('en-CA', { timeZone: timezone })

/** Upcoming first (soonest), then past events, most recent first. */
export function orderEvents(events, today) {
  const upcoming = events.filter((e) => e.start >= today).sort((a, b) => a.start.localeCompare(b.start) || a.slug.localeCompare(b.slug))
  const past = events.filter((e) => e.start < today).sort((a, b) => b.start.localeCompare(a.start) || a.slug.localeCompare(b.slug))
  return [...upcoming, ...past]
}

async function status(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let events
  try { events = flags.event ? [getEvent(config, flags.event)] : listEvents(config) } catch (e) { throw new CliError(e.message) }
  const today = todayIn(config.timezone)
  const ordered = orderEvents(events, today)

  const url = projectDatabaseUrl(io.cwd)
  const saved = process.env.DATABASE_URL
  if (url) process.env.DATABASE_URL = url
  try {
    const figures = await withDb(async () => {
      const out = []
      for (const e of ordered) out.push(await eventFigures(e))
      return out
    })
    if (flags.json) io.out(JSON.stringify({ today, events: figures }))
    else io.out(figures.map(render).join('\n\n'))
    return 0
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  }
}

async function eventFigures(event) {
  const sql = db()
  const on = event.modules
  const features = Object.keys(on).filter((id) => on[id])
  const [reg] = await sql`
    select count(*)::int as n,
           count(*) filter (where source = 'site')::int as site
    from registrations
    where event_slug = ${event.slug} and status = 'confirmed'`
  const [addr] = await sql`
    select count(distinct lower(email))::int as n from registrations
    where event_slug = ${event.slug} and status = 'confirmed'`
  const registered = { count: reg.n, site: reg.site, imported: reg.n - reg.site }
  const figures = {
    slug: event.slug, title: event.title, type: event.type, start: event.start, end: event.end ?? null,
    features, registered, addresses: addr.n,
  }

  if (on.checkin) {
    // Distinct registrations, so the figure can never pass its denominator.
    const [c] = await sql`
      select count(*)::int as n from checkins c
      join registrations r on r.id = c.registration_id
      where c.event_slug = ${event.slug} and r.event_slug = ${event.slug} and r.status = 'confirmed'`
    figures.checkedIn = { count: c.n, of: registered.count }
  }

  // The ledger is written by `send` as "<event>:<template>", and the feedback
  // invitation as "feedback:<event>", a certificate email as
  // "certificate:<event>:<kind>"; other kinds (confirmations) are not this
  // event's broadcasts. Only a row with a provider id was sent.
  const [{ t }] = await sql`select to_regclass('mail_sends')::text as t`
  const prefix = `${event.slug}:`
  const cert = `certificate:${event.slug}:`
  const rows = t
    ? await sql`
        select kind, count(*)::int as n from mail_sends
        where (left(kind, ${prefix.length}) = ${prefix} or left(kind, ${cert.length}) = ${cert} or kind = ${feedbackKinds(event.slug).exact} or kind like ${feedbackKinds(event.slug).pattern} escape '\\') and provider_id is not null
        group by kind order by kind`
    : []
  figures.sent = rows.map((r) => ({ kind: r.kind, count: r.n, of: addr.n }))

  if (on.teams) {
    const [tm] = await sql`select count(*)::int as n from teams where event_slug = ${event.slug} and not is_fixture and archived_at is null`
    figures.teams = { teams: tm.n }
    if (on.proposals) {
      const [p] = await sql`
        select count(distinct p.team_id)::int as n from proposals p
        join teams t on t.id = p.team_id
        where p.event_slug = ${event.slug} and not t.is_fixture and t.archived_at is null`
      figures.teams.proposals = p.n
    }
    figures.teams.of = tm.n
  }
  return figures
}

function render(f) {
  const lines = [
    `${f.title} (${f.slug}): ${f.type}, ${f.start}${f.end && f.end !== f.start ? ` to ${f.end}` : ''}`,
    `  Features: ${f.features.join(', ') || 'none'}`,
    `  Registered ${f.registered.count} (site ${f.registered.site}, imported ${f.registered.imported}); confirmed registrations only. Registered counts passes (one per ticket); Sent counts addresses (one per email)`,
  ]
  if (f.checkedIn) lines.push(`  Checked in ${f.checkedIn.count} of ${f.checkedIn.of}`)
  if (f.sent.length) for (const s of f.sent) lines.push(`  Sent ${s.count} of ${s.of} addresses "${s.kind}"`)
  else lines.push(`  Sent 0 of ${f.addresses} addresses (no event mail sent yet)`)
  if (f.teams) {
    lines.push(`  Teams ${f.teams.teams}${f.teams.proposals === undefined ? '' : `, proposals ${f.teams.proposals} of ${f.teams.of}`}`)
  }
  return lines.join('\n')
}
