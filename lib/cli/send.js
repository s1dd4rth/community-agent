// `community-agent send`: one template to one segment of one event.
//
// THIS IS THE COMMAND THAT REACHES PEOPLE, so it cannot send to anybody a human
// has not first seen counted. Without flags it is a dry run: it prints how many
// would get the message and why the rest would not, and writes one complete
// rendered message to a file to read. --send then needs --confirm with the
// number the dry run would print AT THAT MOMENT, recomputed here rather than
// remembered, so a registration that arrives between the dry run and the send
// turns an old "yes" into a refusal instead of an email nobody approved.
//
// What it sends with is sendBatch, unchanged: the opt-out list, the send-once
// ledger and the rule that only a provider id counts as sent all live there.
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readConfigModule, loadMailConfig } from '../config.js'
import { getEvent } from '../events.js'
import { segment, segmentTotal, firstName, SEGMENTS, NEEDS_CHECKIN, SEGMENT_FEATURE, SEGMENT_TABLES } from '../segments.js'
import { linkUrl } from '../crew.js'
import { db } from '../db.js'
import { send, sendBatch } from '../mail/index.js'
import { unsubscribeUrl, unsubscribeHeaders } from '../unsubscribe.js'
import { passUrl } from '../checkin.js'
import { feedbackUrl } from '../feedback.js'
import { checkEmail } from '../email-check.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl } from './project.js'

const OPTIONS = {
  event: { type: 'string' },
  template: { type: 'string' },
  to: { type: 'string' },
  test: { type: 'string' },
  send: { type: 'boolean' },
  confirm: { type: 'string' },
}

export const USAGE = `community-agent send --event <slug> --template <name> --to <${SEGMENTS.join('|')}> [--test <address>] [--send --confirm <N>]`

export const PLACEHOLDERS = [
  'first_name', 'event_title', 'pass_url', 'unsubscribe_url',
  'session_title', 'session_time', 'hall_name', 'crew_url', 'feedback_url',
  // badge_url and album_url are the event's own links (events[i].badges, .album),
  // the same for everyone in a segment. certificate_urls is filled only by
  // `community-agent certificates`, which sends one message per address.
  'badge_url', 'album_url', 'certificate_urls',
]

// What each segment CANNOT fill. A placeholder it cannot fill would go out as a
// blank in the middle of a sentence, so the dry run refuses the template before
// anything is counted. (pass_url for the registration segments has its own
// rules below: it needs check-in on and a signing key.)
const SESSION_FIELDS = ['session_title', 'session_time', 'hall_name']
const UNFILLABLE = {
  registered: [...SESSION_FIELDS, 'crew_url'],
  'checked-in': [...SESSION_FIELDS, 'crew_url'],
  'not-checked-in': [...SESSION_FIELDS, 'crew_url'],
  // Feedback is asked on a pass, and speakers and volunteers hold none.
  speakers: ['pass_url', 'crew_url', 'feedback_url'],
  volunteers: ['pass_url', 'feedback_url', ...SESSION_FIELDS],
}
// Which events[i].badges key each segment reads. Anything without its own badge
// (and a segment whose key is not set) falls back to the attendee one.
const BADGE_KEY = { speakers: 'speaker', volunteers: 'volunteer' }

/**
 * The badge link for a segment, or a CliError naming the config key to set.
 * `at` is the event's place in the config, like "events[0]".
 */
export function badgeLink(event, segmentName, at) {
  const want = BADGE_KEY[segmentName] || 'attendee'
  const url = event.badges?.[want] || event.badges?.attendee
  if (url) return url
  throw new CliError(`The template uses {{badge_url}}, but ${at}.badges.${want} is not set`
    + `${want === 'attendee' ? '' : ` (nor ${at}.badges.attendee, which it falls back to)`}. Add the badge link to community.config.js.`)
}

const TEMPLATE_NAME = /^[a-z0-9][a-z0-9_-]*$/i
const PACKAGE_TEMPLATES = fileURLToPath(new URL('../../templates/', import.meta.url))

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
    for (const f of ['event', 'template', 'to']) if (!flags[f]) throw new Error(`--${f} is required`)
    if (!SEGMENTS.includes(flags.to)) throw new Error(`--to must be one of ${SEGMENTS.join(', ')}, not "${flags.to}"`)
    if (!TEMPLATE_NAME.test(flags.template)) throw new Error(`--template is a name like "reminder", not a path: "${flags.template}"`)
    if (flags.test !== undefined && (flags.send || flags.confirm !== undefined)) throw new Error('--test sends one copy only; it does not go with --send or --confirm')
    if (flags.test !== undefined && checkEmail(flags.test).reason === 'syntax') throw new Error(`--test needs an email address, not "${flags.test}"`)
    if (flags.confirm !== undefined && !flags.send) throw new Error('--confirm goes with --send')
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await sendCommand(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

/** Every {{name}} in a piece of text, in order of first appearance. */
export function placeholders(text) {
  return [...new Set([...String(text).matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((m) => m[1]))]
}

export const fill = (text, vars) => text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_, k) => vars[k] ?? '')
// A subject is one line: a speaker on two sessions has two lines of title.
const oneLine = (vars) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\s*\n\s*/g, '; ') : v]))

/**
 * "Saturday 14 March, 09:30–10:00": a session's slot on the wall clock of the
 * event's timezone, which is what the organiser and the speaker both read.
 */
export function sessionTime(session, timeZone) {
  const part = (d, opts) => new Intl.DateTimeFormat('en-GB', { timeZone, ...opts }).format(d)
  const day = part(session.starts_at, { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^(\w+),?\s+/, '$1 ')
  const clock = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
  return `${day}, ${part(session.starts_at, clock)}–${part(session.ends_at, clock)}`
}

/** Placeholder values for a speaker: one line per session, in start order. */
export function sessionVars(sessions, timeZone) {
  const lines = (f) => sessions.map(f).join('\n')
  return {
    session_title: lines((s) => s.title),
    session_time: lines((s) => sessionTime(s, timeZone)),
    hall_name: lines((s) => s.hall_name),
  }
}

/**
 * templates/<name>.txt from the project first, then the package's own. The
 * first line is "subject: …"; the body follows after a blank line.
 */
export function loadSendTemplate(name, cwd) {
  const path = [resolve(cwd, 'templates', `${name}.txt`), join(PACKAGE_TEMPLATES, `${name}.txt`)].find(existsSync)
  if (!path) throw new CliError(`No template "${name}". Put it at templates/${name}.txt in this project.`)
  const [first, ...rest] = readFileSync(path, 'utf8').split('\n')
  const m = first.match(/^subject:\s*(.+?)\s*$/i)
  if (!m) throw new CliError(`The first line of ${path} must be "subject: …".`)
  const template = { path, subject: m[1], body: rest.join('\n').replace(/^\s*\n/, '') }
  // Checked before anything is read from the database, let alone sent: a hole
  // in a message is found on the organiser's screen, not in four hundred inboxes.
  const unknown = placeholders(`${template.subject}\n${template.body}`).filter((p) => !PLACEHOLDERS.includes(p))
  if (unknown.length) {
    throw new CliError(`${path} uses ${unknown.map((p) => `{{${p}}}`).join(', ')}, which ${unknown.length === 1 ? 'is not a placeholder' : 'are not placeholders'}. `
      + `Use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}.`)
  }
  return template
}

// For the length of one command, point the process at the project's database
// and config, as `import` does: sendBatch reads both from the environment.
export async function inProject(cwd, fn) {
  const set = { DATABASE_URL: projectDatabaseUrl(cwd) }
  if (!process.env.COMMUNITY_CONFIG_JSON?.trim()) set.COMMUNITY_CONFIG = resolve(cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)
  const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(set)) if (v) process.env[k] = v
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

async function sendCommand(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  const checkin = Boolean(event.modules.checkin)
  const feature = SEGMENT_FEATURE[flags.to]
  if (feature && !event.modules[feature]) {
    throw new CliError(`${flags.to} is off for this event (${event.slug}). Turn it on with modules: { ${feature}: true } on that event in community.config.js.`)
  }
  if (NEEDS_CHECKIN.has(flags.to) && !checkin) {
    throw new CliError(`check-in is off for ${event.slug}, so nobody there is ${flags.to}. Use --to registered, or turn it on with modules: { checkin: true }.`)
  }
  const template = loadSendTemplate(flags.template, io.cwd)
  const used = placeholders(`${template.subject}\n${template.body}`)
  const cannot = UNFILLABLE[flags.to].filter((p) => used.includes(p))
  if (cannot.length) {
    throw new CliError(`${template.path} uses ${cannot.map((p) => `{{${p}}}`).join(', ')}, which the ${flags.to} segment cannot fill. `
      + 'Take it out, or send this template to a segment that can.')
  }
  if (used.includes('certificate_urls')) {
    throw new CliError(`${template.path} uses {{certificate_urls}}, which only \`community-agent certificates\` can fill: `
      + 'it sends one message per address, with every certificate that address holds. Use that command for certificates.')
  }
  const at = `events[${config.events.findIndex((e) => e.slug === event.slug)}]`
  if (used.includes('badge_url') && !event.modules.badges) {
    throw new CliError(`${template.path} uses {{badge_url}}, but the badges feature is off for ${event.slug}. `
      + 'Turn it on with modules: { badges: true } on that event in community.config.js.')
  }
  const badgeUrl = used.includes('badge_url') ? badgeLink(event, flags.to, at) : ''
  let albumUrl = ''
  if (used.includes('album_url')) {
    if (!event.album) throw new CliError(`${template.path} uses {{album_url}}, but ${at}.album is not set. Add the photos album link to community.config.js.`)
    albumUrl = event.album
  }
  const usesPass = used.includes('pass_url')
  const usesCrew = used.includes('crew_url')
  const usesFeedback = used.includes('feedback_url')
  if (usesPass && !checkin) {
    throw new CliError(`${template.path} uses {{pass_url}}, but check-in is off for ${event.slug}, so there is no door pass to link to.`)
  }
  if (usesFeedback && !event.modules.feedback) {
    throw new CliError(`${template.path} uses {{feedback_url}}, but feedback is off for ${event.slug}, so there is no form to link to. `
      + 'Turn it on with modules: { feedback: true } on that event in community.config.js.')
  }
  return inProject(io.cwd, () => withDb(() => work(flags, io, { event, template, usesPass, usesCrew, usesFeedback, badgeUrl, albumUrl })))
}

async function work(flags, io, { event, template, usesPass, usesCrew, usesFeedback, badgeUrl, albumUrl }) {
  let mail
  try { ({ mail } = await loadMailConfig()) } catch (e) { throw new CliError(e.message) }
  const siteRoot = String(mail.siteUrl || '').replace(/\/+$/, '')

  // A pass link that cannot be signed renders as nothing, and the message goes
  // out saying "your pass:" followed by a blank. Refused before anything is
  // counted, previewed or sent.
  if (usesPass && !passUrl(mail.siteUrl, 'check')) {
    throw new CliError(`${template.path} uses {{pass_url}}, but no door pass can be signed: `
      + (mail.siteUrl ? '' : 'site.url is not set, and ')
      + 'BADGE_SECRET must be set to at least 16 characters, the same value the server has. '
      + 'Set it in .env, then run `npm run key:check` to confirm this machine signs what the server accepts.')
  }

  // A crew link that cannot be signed renders as nothing, the same blank in the
  // middle of a sentence as an unsigned pass: refused before anything is counted.
  if (usesCrew && !crewUrlSignable(mail.siteUrl)) {
    throw new CliError(`${template.path} uses {{crew_url}}, but no crew link can be signed: `
      + (mail.siteUrl ? '' : 'site.url is not set, and ')
      + 'BADGE_SECRET must be set to at least 16 characters, the same value the server has.')
  }

  // The same blank, for the feedback link.
  if (usesFeedback && !feedbackSignable(mail.siteUrl)) {
    throw new CliError(`${template.path} uses {{feedback_url}}, but no feedback link can be signed: `
      + (mail.siteUrl ? '' : 'site.url is not set, and ')
      + 'BADGE_SECRET must be set to at least 16 characters, the same value the server has.')
  }

  // A test copy carries nobody's details: it opens with "there", and its door
  // pass is a marked sample that is not a signed pass for any registration.
  // Only the way out is real, and it is the test address's own.
  if (flags.test !== undefined) {
    return testCopy(flags, io, template, {
      first_name: 'there',
      event_title: event.title,
      pass_url: `${siteRoot}/pass?r=sample&s=sample-not-a-real-pass`,
      unsubscribe_url: unsubscribeUrl(flags.test, mail.siteUrl),
      session_title: '[session title]',
      session_time: '[session date and time]',
      hall_name: '[hall name]',
      crew_url: `${siteRoot}/crew?t=sample-not-a-real-link`,
      feedback_url: `${siteRoot}/feedback?k=sample&s=sample-not-a-real-link`,
      badge_url: badgeUrl,
      album_url: albumUrl,
    })
  }

  await requireSegmentTables(flags.to)
  const people = await segment(event.slug, flags.to)
  const render = (person, address = person.email) => {
    const vars = {
      first_name: firstName(person.name),
      event_title: event.title,
      pass_url: passBlock(mail.siteUrl, person.registrationIds || [person.registrationId]),
      unsubscribe_url: unsubscribeUrl(address, mail.siteUrl),
      ...(person.sessions ? sessionVars(person.sessions, event.timezone) : {}),
      crew_url: person.crewLinkId ? linkUrl(mail.siteUrl, person.crewLinkId) : '',
      feedback_url: feedbackBlock(mail.siteUrl, person.registrationIds || [person.registrationId]),
      badge_url: badgeUrl,
      album_url: albumUrl,
    }
    return { to: address, subject: fill(template.subject, oneLine(vars)), text: fill(template.body, vars) }
  }

  // An address that is not an address cannot be delivered and would only come
  // back as a failure; it is left out and counted, never silently dropped.
  const valid = people.filter((p) => checkEmail(p.email).reason !== 'syntax')
  const invalid = people.length - valid.length
  const kind = ledgerKind(event.slug, flags.template, usesFeedback)
  const messages = valid.map((p) => ({ ...render(p), once: { kind, key: p.email.toLowerCase() } }))

  const dry = await sendBatch(messages, { dryRun: true })
  const n = dry.would

  if (flags.send) return sendGuarded(flags, io, { messages, dry, mail })

  const first = messages.find((m) => m.to === dry.recipients[0])
  // The subject on the terminal names nobody: per-person placeholders are
  // filled with neutral stand-ins. The preview file has the real one.
  const subject = fill(template.subject, {
    first_name: 'there', event_title: event.title, pass_url: '[door pass link]', unsubscribe_url: '[unsubscribe link]',
    session_title: '[session title]', session_time: '[session time]', hall_name: '[hall name]', crew_url: '[crew link]',
    feedback_url: '[feedback link]', badge_url: '[badge link]', album_url: '[album link]',
  })
  io.out(`${n} will get "${subject}" via ${dry.provider} (${dry.skipped} already sent, ${dry.optedOut} opted out, of ${people.length} in ${flags.to}).`)
  if (flags.to === 'speakers') {
    const t = await segmentTotal(event.slug, 'speakers')
    io.out(`${people.length} addresses of ${t.total} speakers on a confirmed session (${t.noEmail} with no email).`)
  }
  if (flags.to === 'volunteers') {
    const t = await segmentTotal(event.slug, 'volunteers')
    io.out(`${people.length} of ${t.total} volunteers on file (${t.withdrawn} withdrawn, not sent).`)
  }
  if (dry.skipped > 0) io.out(`${dry.skipped} already sent this template.`)
  const several = usesPass ? valid.filter((p) => (p.registrationIds?.length || 1) > 1).length : 0
  if (several) {
    io.out(`${several} of ${people.length} addresses hold more than one pass; their message lists every pass.`)
  }
  if (invalid) io.out(`${invalid} of ${people.length} in ${flags.to} have an address that is not valid and are left out.`)
  if (first) {
    const dir = join(io.cwd, '.data', 'previews')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${event.slug}-${flags.template}.txt`)
    writeFileSync(path, preview(first, mail))
    io.out(`One full message, as the first of them would get it: ${path} (it contains that one recipient's address).`)
    io.out(`To send it: add --test <your address> for a copy to yourself, or --send --confirm ${n}.`)
  } else {
    io.out('Nobody would get it, so there is nothing to preview or send.')
  }
  return 0
}

/**
 * The guarded half of every command that mails people: refuse the console
 * provider and a placeholder setup, check --confirm against the count the dry
 * run `dry` just made, send, and report what happened. `messages` are what the
 * count was made from, each with its send-once `once`. Exits 0 only when
 * nothing failed and nothing was left unattempted.
 */
export async function sendGuarded(flags, io, { messages, dry, mail }) {
  const n = dry.would
  // The console provider prints instead of sending. Letting --send through
  // would report "Sent 3 of 3" for three messages that reached a terminal.
  if (dry.provider === 'console') throw new CliError(consoleRefusal())
  const placeholder = placeholderSetup(mail)
  if (placeholder.length) {
    throw new CliError(`--send would mail real people from a setup still using placeholders: ${placeholder.join('; ')}. `
      + 'Fix it in community.config.js and run the dry run again.')
  }
  if (!/^\d+$/.test(flags.confirm ?? '') || Number(flags.confirm) !== n) {
    throw new CliError(`--confirm must be ${n}, the number right now.`)
  }
  await io.beforeSend?.() // a seam for tests: what changes between the count and the send
  const res = await sendBatch(messages)
  const failed = res.failed.length
  const unattempted = res.unattempted?.length || 0
  // People the count included but sendBatch dropped: they opted out, or
  // another run sent to them, in the moment between counting and sending.
  const lateOut = Math.max(0, res.optedOut - dry.optedOut)
  const lateSent = Math.max(0, res.skipped - dry.skipped)
  io.out(`Sent ${res.sent} of ${n} via ${res.provider}. Failed ${failed}.`
    + (lateOut ? ` ${lateOut} opted out since the dry run.` : '')
    + (lateSent ? ` ${lateSent} already sent by another run.` : ''))
  if (unattempted) {
    const why = res.stoppedBy === 'quota' ? `the provider's quota was reached${res.retryAt ? ` (try again after ${res.retryAt})` : ''}` : `it stopped early: ${res.error}`
    io.out(`${unattempted} of ${n} were not attempted, because ${why}.`)
  }
  if (failed || unattempted) {
    io.out('Run the dry run again for the new count, then send again: everyone already sent is skipped.')
    return 1
  }
  return 0
}

// The speakers and volunteers segments read tables that `setup` makes; without
// them the query would fail with a database error instead of a next step.
async function requireSegmentTables(to) {
  const need = SEGMENT_TABLES[to]
  if (!need) return
  const have = (await db()`select table_name from information_schema.tables where table_schema = 'public'`).map((r) => r.table_name)
  const missing = need.filter((t) => !have.includes(t))
  if (missing.length) throw new CliError(`The database has no ${missing.join(', ')} table yet. Run \`npm run setup\` first.`)
}

/**
 * The send-once ledger key. The template named `feedback` is the invitation and
 * is recorded as `feedback:<event>`; any other template that carries
 * {{feedback_url}} (a reminder) is `feedback:<event>:<template>`, so it is its
 * own send and does not skip people the invitation already reached. The
 * feedback summary counts both as invited. Every other template is
 * `<event>:<template>`.
 */
export const ledgerKind = (slug, template, usesFeedback) => {
  if (!usesFeedback) return `${slug}:${template}`
  return template === 'feedback' ? `feedback:${slug}` : `feedback:${slug}:${template}`
}

function feedbackSignable(siteUrl) {
  try { return Boolean(siteUrl) && Boolean(feedbackUrl(siteUrl, 'reg:0')) } catch { return false }
}

/**
 * What {{feedback_url}} becomes: the one link, or for an address holding
 * several registrations, one per pass, each signed for its own registration.
 */
export function feedbackBlock(siteUrl, ids) {
  const urls = ids.filter(Boolean).map((id) => feedbackUrl(siteUrl, `reg:${id}`))
  if (!urls.length) return null
  if (urls.length === 1) return urls[0]
  return urls.map((u, i) => `Pass ${i + 1} of ${urls.length}: ${u}`).join('\n')
}

function crewUrlSignable(siteUrl) {
  try { return Boolean(siteUrl) && /\/crew\?t=/.test(linkUrl(siteUrl, '0'.repeat(12))) } catch { return false }
}

/**
 * What {{pass_url}} becomes: the one link, or for an address holding several
 * registrations, every pass on its own line, labelled "Pass 1 of 3: …".
 */
export function passBlock(siteUrl, ids) {
  const urls = ids.filter(Boolean).map((id) => passUrl(siteUrl, id))
  if (!urls.length || urls.some((u) => !u)) return null
  if (urls.length === 1) return urls[0]
  return urls.map((u, i) => `Pass ${i + 1} of ${urls.length}: ${u}`).join('\n')
}

/**
 * What `init` writes and nobody should send real mail with: a localhost
 * site.url (every link in the message points at the sender's laptop) and an
 * example.org / example.com sender (a domain nobody can send from, so the
 * provider bounces it or, worse, sends it unauthenticated).
 */
export function placeholderSetup(mail) {
  const out = []
  let host = ''
  try { host = new URL(String(mail.siteUrl || '')).hostname } catch { /* not a URL */ }
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
    out.push(`site.url is ${mail.siteUrl}, so every link in the message points at this machine — set it to the deployment's public address`)
  }
  const from = String(mail.from || '')
  const address = (from.match(/<([^>]+)>/)?.[1] || from).trim().toLowerCase()
  if (/@example\.(org|com)$/.test(address)) {
    out.push(`mail.from is ${address}, a placeholder domain — set it to an address on a domain your provider sends for`)
  }
  return out
}

export function consoleRefusal() {
  return 'The mail provider is console, which prints each message here instead of sending it, so --send would reach nobody. '
    + 'Set mail.provider in community.config.js to resend, usesend or smtp, put its key in .env, and run the dry run again.'
    + (process.env.MAIL_PROVIDER === 'console'
      ? ' MAIL_PROVIDER=console is set (in the environment or .env) and overrides mail.provider: remove it.'
      : '')
}

// One copy to the organiser, marked, never in the ledger.
export async function testCopy(flags, io, template, vars) {
  const res = await send({ to: flags.test, subject: `[TEST] ${fill(template.subject, vars)}`, text: fill(template.body, vars) })
  if (res.skipped) throw new CliError(`${flags.test} has opted out of mail, so the test copy was not sent.`)
  io.out(`Sent one test copy to ${flags.test}. Nothing was recorded; nobody else was written to.`)
  return 0
}

/** The message as it would leave: headers, a blank line, the body. */
export function preview(msg, mail) {
  const replyTo = msg.replyTo || mail.replyTo
  const headers = {
    From: mail.from,
    ...(replyTo ? { 'Reply-To': replyTo } : {}),
    To: msg.to,
    Subject: msg.subject,
    ...(unsubscribeHeaders(msg.to, mail.siteUrl, replyTo) || {}),
  }
  return `${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${msg.text}`
}
