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
import { segment, firstName, SEGMENTS, NEEDS_CHECKIN } from '../segments.js'
import { send, sendBatch } from '../mail/index.js'
import { unsubscribeUrl, unsubscribeHeaders } from '../unsubscribe.js'
import { passUrl } from '../checkin.js'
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

export const PLACEHOLDERS = ['first_name', 'event_title', 'pass_url', 'unsubscribe_url']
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

const fill = (text, vars) => text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_, k) => vars[k] ?? '')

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
async function inProject(cwd, fn) {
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
  if (NEEDS_CHECKIN.has(flags.to) && !checkin) {
    throw new CliError(`check-in is off for ${event.slug}, so nobody there is ${flags.to}. Use --to registered, or turn it on with modules: { checkin: true }.`)
  }
  const template = loadSendTemplate(flags.template, io.cwd)
  const usesPass = placeholders(`${template.subject}\n${template.body}`).includes('pass_url')
  if (usesPass && !checkin) {
    throw new CliError(`${template.path} uses {{pass_url}}, but check-in is off for ${event.slug}, so there is no door pass to link to.`)
  }
  return inProject(io.cwd, () => withDb(() => work(flags, io, { event, template, usesPass })))
}

async function work(flags, io, { event, template, usesPass }) {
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

  // A test copy carries nobody's details: it opens with "there", and its door
  // pass is a marked sample that is not a signed pass for any registration.
  // Only the way out is real, and it is the test address's own.
  if (flags.test !== undefined) {
    return testCopy(flags, io, template, {
      first_name: 'there',
      event_title: event.title,
      pass_url: `${siteRoot}/pass?r=sample&s=sample-not-a-real-pass`,
      unsubscribe_url: unsubscribeUrl(flags.test, mail.siteUrl),
    })
  }

  const people = await segment(event.slug, flags.to)
  const render = (person, address = person.email) => {
    const vars = {
      first_name: firstName(person.name),
      event_title: event.title,
      pass_url: passBlock(mail.siteUrl, person.registrationIds || [person.registrationId]),
      unsubscribe_url: unsubscribeUrl(address, mail.siteUrl),
    }
    return { to: address, subject: fill(template.subject, vars), text: fill(template.body, vars) }
  }

  // An address that is not an address cannot be delivered and would only come
  // back as a failure; it is left out and counted, never silently dropped.
  const valid = people.filter((p) => checkEmail(p.email).reason !== 'syntax')
  const invalid = people.length - valid.length
  const kind = `${event.slug}:${flags.template}`
  const messages = valid.map((p) => ({ ...render(p), once: { kind, key: p.email.toLowerCase() } }))

  const dry = await sendBatch(messages, { dryRun: true })
  const n = dry.would

  if (flags.send) {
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

  const first = messages.find((m) => m.to === dry.recipients[0])
  // The subject on the terminal names nobody: per-person placeholders are
  // filled with neutral stand-ins. The preview file has the real one.
  const subject = fill(template.subject, {
    first_name: 'there', event_title: event.title, pass_url: '[door pass link]', unsubscribe_url: '[unsubscribe link]',
  })
  io.out(`${n} will get "${subject}" via ${dry.provider} (${dry.skipped} already sent, ${dry.optedOut} opted out, of ${people.length} in ${flags.to}).`)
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

function consoleRefusal() {
  return 'The mail provider is console, which prints each message here instead of sending it, so --send would reach nobody. '
    + 'Set mail.provider in community.config.js to resend, usesend or smtp, put its key in .env, and run the dry run again.'
    + (process.env.MAIL_PROVIDER === 'console'
      ? ' MAIL_PROVIDER=console is set (in the environment or .env) and overrides mail.provider: remove it.'
      : '')
}

// One copy to the organiser, marked, never in the ledger.
async function testCopy(flags, io, template, vars) {
  const res = await send({ to: flags.test, subject: `[TEST] ${fill(template.subject, vars)}`, text: fill(template.body, vars) })
  if (res.skipped) throw new CliError(`${flags.test} has opted out of mail, so the test copy was not sent.`)
  io.out(`Sent one test copy to ${flags.test}. Nothing was recorded; nobody else was written to.`)
  return 0
}

/** The message as it would leave: headers, a blank line, the body. */
function preview(msg, mail) {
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
