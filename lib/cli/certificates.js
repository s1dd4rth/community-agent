// `community-agent certificates`: email people the links to their certificates.
//
// THIS REACHES PEOPLE, so it follows the same order as `send`: a dry run that
// counts and previews, `--test <address>` for one marked copy to yourself, then
// `--send --confirm <N>` with the count the dry run prints at that moment (the
// guarded half is send.js's sendGuarded, the same code).
//
// What differs from `send`:
//   - ONE EMAIL PER ADDRESS, LISTING EVERY CERTIFICATE THE ADDRESS HOLDS. A
//     buyer with two passes, both of which qualify, gets one message with two
//     links ("Pass 1 of 2: …"), the way {{feedback_url}} does it.
//   - N, the number --confirm must match, counts emails (addresses), after
//     skipping addresses already sent and people who need a font. The dry run
//     prints passes and addresses both.
//   - A name the certificate font cannot draw is never mailed a link that would
//     404. Those people are listed by subject ("reg:12"), never by name or
//     address, and are left out of N and the send. `certificates.font` fixes it.
//   - If the kind's own title, wording or signatories cannot be drawn by the
//     configured font, the command refuses and names the config path.
//
//   - A TOP-UP. The send-once ledger kind is `certificate:<event>:<kind>`, keyed
//     on the lowercased address, and its row records the subjects the email
//     carried (mail_sends.subjects). An address is skipped only when every pass
//     it holds now was in an earlier email; if it holds one more (a font was
//     set, a missed scan was accepted) it gets one more email listing ALL its
//     links, the new ones marked. Top-ups count in N, and the dry run says so.
// Only a provider id counts as sent (sendBatch).
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join, relative, isAbsolute, sep } from 'node:path'
import { readConfigModule, loadMailConfig } from '../config.js'
import { getEvent } from '../events.js'
import { firstName } from '../segments.js'
import { sendBatch } from '../mail/index.js'
import { alreadySent, carried, hasSubjectsColumn } from '../mail/sends.js'
import { unsubscribeUrl } from '../unsubscribe.js'
import { checkEmail } from '../email-check.js'
import { eligible } from '../certificates/eligible.js'
import { certificateUrl } from '../certificates/link.js'
import { renderCertificate, nameChecker, certificateDate, assetPaths } from '../certificates/pdf.js'
import { CliError, CONFIG_FILE, parseFlags, withDb } from './project.js'
import { loadSendTemplate, placeholders, fill, inProject, preview, testCopy, sendGuarded } from './send.js'

const SAMPLE_ADDRESS = 'sample@example.org'
const KINDS = ['participation', 'volunteer', 'speaker']
const OPTIONS = {
  event: { type: 'string' },
  kind: { type: 'string' },
  sample: { type: 'string' },
  test: { type: 'string' },
  send: { type: 'boolean' },
  confirm: { type: 'string' },
}

export const USAGE = `community-agent certificates --event <slug> --kind <${KINDS.join('|')}> [--sample <dir>] [--test <address>] [--send --confirm <N>]`

// What a certificate email can say. Volunteers have their own wording; speakers
// and participants share the general one. A project's templates/ wins.
const TEMPLATE = { participation: 'certificate', speaker: 'certificate', volunteer: 'certificate-volunteer' }
const ALLOWED = ['first_name', 'event_title', 'certificate_urls', 'unsubscribe_url']
const WHO = { participation: 'registrations', volunteer: 'volunteers', speaker: 'speakers' }

export async function run(argv, io) {
  let flags
  try {
    flags = parseFlags(argv, OPTIONS)
    for (const f of ['event', 'kind']) if (!flags[f]) throw new Error(`--${f} is required`)
    if (!KINDS.includes(flags.kind)) throw new Error(`--kind must be one of ${KINDS.join(', ')}, not "${flags.kind}"`)
    if (flags.test !== undefined && (flags.send || flags.confirm !== undefined)) throw new Error('--test sends one copy only; it does not go with --send or --confirm')
    if (flags.test !== undefined && checkEmail(flags.test).reason === 'syntax') throw new Error(`--test needs an email address, not "${flags.test}"`)
    if (flags.confirm !== undefined && !flags.send) throw new Error('--confirm goes with --send')
    if (flags.sample !== undefined && (flags.send || flags.test !== undefined)) throw new Error('--sample chooses where the dry run writes its files; it does not go with --send or --test')
    if (flags.sample !== undefined && !flags.sample.trim()) throw new Error('--sample needs a directory')
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
  try {
    return await certificatesCommand(flags, io)
  } catch (e) {
    if (!(e instanceof CliError)) throw e
    io.err(e.message)
    return e.code
  }
}

async function certificatesCommand(flags, io) {
  let config
  try { config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE)) } catch (e) { throw new CliError(e.message) }
  let event
  try { event = getEvent(config, flags.event) } catch (e) { throw new CliError(e.message) }
  const at = `events[${config.events.findIndex((e) => e.slug === event.slug)}]`
  if (!event.modules.certificates) {
    throw new CliError(`certificates are off for ${event.slug}. Turn them on with modules: { certificates: true } on that event in community.config.js.`)
  }
  if (!event.certificates?.kinds?.[flags.kind]) {
    throw new CliError(`${event.slug} has no ${flags.kind} certificate: add ${at}.certificates.kinds.${flags.kind} (title, wording, signatories) to community.config.js.`)
  }
  const template = loadSendTemplate(TEMPLATE[flags.kind], io.cwd)
  const stray = placeholders(`${template.subject}\n${template.body}`).filter((p) => !ALLOWED.includes(p))
  if (stray.length) {
    throw new CliError(`${template.path} uses ${stray.map((p) => `{{${p}}}`).join(', ')}, which a certificate email cannot fill. Use ${ALLOWED.map((p) => `{{${p}}}`).join(', ')}.`)
  }
  return inProject(io.cwd, () => withDb(() => work(flags, io, { event, template, at })))
}

// "Pass 1 of 2: …" for an address holding several, the bare link for one. In a
// top-up, `fresh[i]` marks a link the address has not been sent before.
export function linkBlock(urls, fresh = []) {
  if (urls.length === 1) return fresh[0] ? `New: ${urls[0]}` : urls[0]
  return urls.map((u, i) => `Pass ${i + 1} of ${urls.length}${fresh[i] ? ' (new)' : ''}: ${u}`).join('\n')
}

async function work(flags, io, { event, template, at }) {
  let mail
  try { ({ mail } = await loadMailConfig()) } catch (e) { throw new CliError(e.message) }
  const siteRoot = String(mail.siteUrl || '').replace(/\/+$/, '')
  const block = event.certificates
  const date = certificateDate(event)
  const render = (name, talks = 0) => renderCertificate({ kind: flags.kind, name, eventTitle: event.title, date, talks, config: block })

  // A link that cannot be signed would go out as a blank where the link goes.
  try {
    certificateUrl(mail.siteUrl, { event: event.slug, kind: flags.kind, subject: 'reg:0' })
    if (!mail.siteUrl) throw new Error('no site url')
  } catch {
    throw new CliError(`No certificate link can be signed: ${mail.siteUrl ? '' : 'site.url is not set, and '}`
      + 'BADGE_SECRET must be set to at least 16 characters, the same value the server has.')
  }

  // The kind's own text and the font, checked with a stand-in name before
  // anything is counted: wording the font cannot draw would 404 for everyone.
  try {
    await render('Sample Name')
  } catch (e) {
    throw new CliError(`The ${flags.kind} certificate cannot be drawn: ${e.message}\n`
      + `Check ${at}.certificates.kinds.${flags.kind} (title, wording, signatories) and ${at}.certificates.font.`)
  }

  // Only assets/** travels with a Vercel deploy: a font, background or signature
  // anywhere else works here and 404s on the server. Said now, with the key.
  const outside = assetPaths(block, flags.kind).filter(({ file }) => {
    const rel = relative(process.cwd(), resolve(process.cwd(), file)) // the folder the PDF code reads from
    return rel.startsWith('..') || isAbsolute(rel) || rel.split(sep)[0] !== 'assets'
  })
  const assetWarnings = outside.map(({ key, file }) =>
    `warning: ${at}.${key} is ${JSON.stringify(file)}, outside assets/. A Vercel deploy carries only assets/**, so every certificate link would fail there. Move it under assets/.`)

  const kindVars = (urls, address, name) => ({
    first_name: name, event_title: event.title, certificate_urls: urls, unsubscribe_url: unsubscribeUrl(address, mail.siteUrl),
  })

  if (flags.test !== undefined) {
    const sample = `${siteRoot}/certificate?e=${encodeURIComponent(event.slug)}&k=${flags.kind}&u=sample&s=sample-not-a-real-link`
    return testCopy(flags, io, template, kindVars(sample, flags.test, 'there'))
  }

  // The ledger's `subjects` column is what tells a top-up from a repeat. Without
  // it a send would record nothing about what it carried, and a later pass could
  // never be mailed; setup adds it, and the server does not run setup.
  if (flags.send && !(await hasSubjectsColumn())) {
    throw new CliError('The send ledger has no `subjects` column yet, so certificate top-ups could not be told apart from repeats: run `npm run setup` (or `community-agent setup`) first.')
  }

  const { people, considered, reasons } = await eligible(event.slug, flags.kind, { event })
  const canDraw = await nameChecker(block)
  const needFont = people.filter((p) => !canDraw(p.name))
  const drawable = people.filter((p) => canDraw(p.name))
  const addressable = drawable.filter((p) => p.email && checkEmail(p.email).reason !== 'syntax')
  const noAddress = drawable.length - addressable.length

  // One message per address: every pass that address holds, oldest first.
  const byAddress = new Map()
  for (const p of addressable) {
    const k = p.email.toLowerCase()
    if (!byAddress.has(k)) byAddress.set(k, { email: p.email, name: p.name, subjects: [] })
    byAddress.get(k).subjects.push(p.subject)
  }
  const kind = `certificate:${event.slug}:${flags.kind}`
  const holders = [...byAddress.values()]
  // An address mailed before whose email lacked one of these passes is sent one
  // more email with ALL its current links, the new ones marked. sendBatch makes
  // the call (once.covers); here the earlier subjects only decide the marks.
  const messages = []
  for (const h of holders) {
    const earlier = carried(await alreadySent(kind, h.email.toLowerCase()))
    const urls = h.subjects.map((subject) => certificateUrl(mail.siteUrl, { event: event.slug, kind: flags.kind, subject }))
    const fresh = h.subjects.map((subject) => earlier !== null && !earlier.includes(subject))
    const vars = kindVars(linkBlock(urls, fresh), h.email, firstName(h.name))
    messages.push({
      to: h.email, subject: fill(template.subject, vars), text: fill(template.body, vars),
      once: { kind, key: h.email.toLowerCase(), covers: h.subjects },
    })
  }

  const dry = await sendBatch(messages, { dryRun: true })
  if (flags.send) return sendGuarded(flags, io, { messages, dry, mail })

  const n = dry.would
  const passes = addressable.length
  for (const w of assetWarnings) io.out(w)
  io.out(`${people.length} of ${considered} confirmed ${WHO[flags.kind]} qualify.`)
  for (const [why, count] of Object.entries(reasons)) io.out(`  ${count} did not: ${why}`)
  if (needFont.length) {
    io.out(`${needFont.length} need a font (${needFont.map((p) => p.subject).join(', ')}). They are left out; set ${at}.certificates.font to a .ttf that has their letters.`)
  }
  if (noAddress) io.out(`${noAddress} of ${people.length} have no valid email address and are left out.`)
  io.out(`${passes} ${passes === 1 ? 'pass goes' : 'passes go'} to ${holders.length} ${holders.length === 1 ? 'address' : 'addresses'}, one email each.`)
  const subject = fill(template.subject, { first_name: 'there', event_title: event.title })
  io.out(`${n} will get "${subject}" via ${dry.provider} (${dry.skipped} already sent, ${dry.optedOut} opted out, of ${holders.length} addresses).`)
  if (dry.topUps > 0) {
    io.out(`${dry.topUps} of them already got an email and now hold more passes: it is sent again, listing every pass, the new ${dry.topUps === 1 ? 'one' : 'ones'} marked.`)
  }
  if (dry.skipped > 0) io.out(`${dry.skipped} ${dry.skipped === 1 ? 'address' : 'addresses'} already sent this certificate.`)

  const first = messages.find((m) => m.to === dry.recipients[0])
  if (!first) {
    io.out('Nobody would get it, so there is nothing to preview or send.')
    return 0
  }
  const dir = flags.sample ? resolve(io.cwd, flags.sample) : join(io.cwd, '.data', 'previews')
  mkdirSync(dir, { recursive: true })
  const stem = join(dir, `${event.slug}-certificate-${flags.kind}`)
  writeFileSync(`${stem}.pdf`, await render('Sample Name', 3))
  // A --sample directory is meant to be looked at and shared: its message is
  // the stand-in --test uses (a made-up recipient and a link that opens nothing),
  // never a real person's address, name or certificate link.
  let shown = first
  if (flags.sample) {
    const stand = `${siteRoot}/certificate?e=${encodeURIComponent(event.slug)}&k=${flags.kind}&u=sample&s=sample-not-a-real-link`
    const vars = kindVars(stand, SAMPLE_ADDRESS, 'there')
    shown = { ...first, to: SAMPLE_ADDRESS, subject: fill(template.subject, vars), text: fill(template.body, vars) }
  }
  writeFileSync(`${stem}.txt`, preview(shown, mail))
  io.out(`One certificate, as the first of them would get it: ${stem}.pdf (a stand-in name, not a real person's).`)
  io.out(flags.sample
    ? `One full message to go with it: ${stem}.txt (a stand-in recipient and link, not a real person's).`
    : `One full message to go with it: ${stem}.txt (it contains that one recipient's address).`)
  io.out(`To send it: add --test <your address> for a copy to yourself, or --send --confirm ${n}.`)
  return 0
}
