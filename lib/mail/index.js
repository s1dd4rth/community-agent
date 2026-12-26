// The one way this platform sends email.
//
// Its predecessor had three: Resend called directly from three different
// modules, a Google Workspace CLI shelled out to from fifteen scripts, and
// send-once guards invented six separate times as six separate columns. Each
// worked. Together they meant no single place to add a dry run, a rate limit,
// an audit trail or a second provider.
//
// Two ideas do most of the work here:
//
//   ONCE. A send is check → send → record, against a table with a unique index.
//   Re-running any script is therefore safe by construction rather than by
//   remembering. The predecessor got this right for meal scans, where a unique
//   index made an offline queue safe to replay, and never applied the same idea
//   to email.
//
//   DRY RUN BY DEFAULT AT THE EDGE. Scripts default to listing recipients and
//   require an explicit flag to send. Kept because it caught real mistakes —
//   including one that would have told fifty-two teams they had written no code
//   when some of them had.

import { loadMailConfig } from '../config.js'
import { recordSend, alreadySent, coversAll } from './sends.js'
import { optedOut } from '../optouts.js'
import { unsubscribeHeaders, canSign } from '../unsubscribe.js'
import * as consoleProvider from './providers/console.js'
import * as resendProvider from './providers/resend.js'
import * as smtpProvider from './providers/smtp.js'
import * as usesendProvider from './providers/usesend.js'

const PROVIDERS = {
  console: consoleProvider,
  resend: resendProvider,
  smtp: smtpProvider,
  usesend: usesendProvider,
}

// Which environment variable holds the key depends on which provider is
// sending. This read RESEND_API_KEY unconditionally, which was correct while
// Resend was the only provider with a key and quietly wrong the moment it was
// not: a second HTTP provider would be handed Resend's key and come back 401,
// which in a log is indistinguishable from a bad token of its own.
const KEYS = { resend: 'RESEND_API_KEY', usesend: 'USESEND_API_KEY' }

function providerContext(provider) {
  return {
    apiKey: KEYS[provider] ? process.env[KEYS[provider]] : undefined,
    // Only useSend reads this. Self-hosting is the point of that project, so
    // its base URL cannot be a constant the way a hosted-only API's can be;
    // unset, the provider falls back to the hosted service.
    baseUrl: process.env.USESEND_BASE_URL,
    smtp: {
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || undefined,
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      secure: process.env.SMTP_SECURE === 'true',
    },
  }
}

/**
 * The provider a send would use, by name, without checking its key.
 *
 * MAIL_PROVIDER, when set, beats mail.provider for every command that sees it —
 * including one read from .env, which is why init no longer writes it there:
 * an .env saying "console" silently outranked a config saying "resend", and a
 * real send printed to a terminal instead.
 */
export function providerName(config) {
  return process.env.MAIL_PROVIDER || config.mail.provider
}

// The console provider reaches nobody. A ledger row is a promise never to send
// again, so recording a console "send" would block the real one later — the
// person is told nothing, ever, because a terminal once printed their message.
const recordable = (provider) => provider.name !== 'console'

async function resolveProvider(config) {
  const want = providerName(config)
  const p = PROVIDERS[want]
  if (!p) throw new Error(`Unknown mail provider "${want}". Use one of: ${Object.keys(PROVIDERS).join(', ')}`)
  // Refusing to fall back silently. A provider that quietly becomes `console`
  // because a key is missing looks exactly like a successful send, and you find
  // out when somebody asks why they never got the email.
  const key = KEYS[want]
  if (key && !process.env[key]) {
    throw new Error(`mail.provider is "${want}" but ${key} is not set. Set it, or set mail.provider to "console".`)
  }
  return p
}

function normalise(message, config) {
  const to = [].concat(message.to).filter(Boolean)
  if (!to.length) throw new Error('mail: no recipient')
  if (!message.subject) throw new Error('mail: no subject')
  if (!message.text && !message.html) throw new Error('mail: no body')
  // Replying to something? Carry the thread with it. Without In-Reply-To the
  // answer arrives as a fresh conversation from an address the person may never
  // have written to, with no sight of the question they asked — which is how a
  // careful reply reads as a form letter.
  const subject = message.inReplyTo && !/^re:/i.test(message.subject)
    ? `Re: ${message.subject}` : message.subject

  // The unsubscribe headers, on every message that carries ONE recipient.
  //
  // Not on a message addressed to several people: the header names one address
  // and there would be no honest way to fill it in, and a header that
  // unsubscribes the wrong person is worse than none.
  //
  // These are what make a mail client show its own unsubscribe button, which is
  // the button people press instead of "mark as spam" — and the difference
  // between those two is one subscriber versus a sending domain's reputation.
  const unsub = to.length === 1
    ? unsubscribeHeaders(to[0], config.mail.siteUrl, message.replyTo || config.mail.replyTo)
    : null

  return {
    ...message,
    to,
    subject,
    ...(unsub ? { headers: { ...unsub, ...(message.headers || {}) } } : {}),
    cc: [].concat(message.cc || []).filter(Boolean),
    from: message.from || config.mail.from,
    replyTo: message.replyTo || config.mail.replyTo,
    ...(message.inReplyTo ? {
      references: message.references || message.inReplyTo,
    } : {}),
  }
}

/**
 * Is this address one we may write to?
 *
 * FAILS CLOSED. If the opt-out table cannot be read we do not send — the
 * opposite of how a metric or a counter should treat a wobbly database, and the
 * difference is the consequence. A lost count is a lost count; a message to
 * somebody who asked not to be written to is unrecallable and arrives with
 * their name on it.
 */
async function suppressed(to) {
  const blocked = await optedOut()
  return to.filter((addr) => blocked.has(String(addr).toLowerCase()))
}

/**
 * Nothing we decided to send goes out without a way to stop receiving it.
 *
 * A list you cannot leave is not a list. The only one-click alternative the
 * recipient has then is the spam button, which costs the whole sending domain
 * rather than one subscriber — so this refuses rather than sending anyway and
 * hoping nobody minds.
 */
function requireUnsubscribe(config) {
  if (canSign() && config.mail.siteUrl) return
  throw new Error(
    'refusing to send: no unsubscribe link can be made.\n'
    + (canSign() ? '' : '  BADGE_SECRET is not set (or is under 16 characters), so the link cannot be signed.\n')
    + (config.mail.siteUrl ? '' : '  site.url is not set, so the link has no origin.\n')
    + '  A message somebody cannot unsubscribe from should not be sent. Transactional\n'
    + '  replies to something a person just did are exempt — pass transactional: true.',
  )
}

/**
 * Send one message.
 *
 * Pass `once: { kind, key }` to make it idempotent — the same (kind, key) will
 * never be sent twice, whatever calls it or how often.
 */
export async function send(message, { once, dryRun = false, transactional = false } = {}) {
  // The mail block alone, validated strictly. Sending does not need the rest of
  // an event config to exist — see loadMailConfig().
  const config = await loadMailConfig()
  const msg = normalise(message, config)

  if (once) {
    const prior = await alreadySent(once.kind, once.key)
    if (prior) return { skipped: true, reason: 'already sent', sentAt: prior.sent_at, id: prior.provider_id }
  }
  // THEY ASKED FOR THIS is the only thing that justifies the exemption. A
  // registration confirmation answers something the person did seconds ago with
  // their own address; refusing it because they once left a mailing list means
  // they sign up and hear nothing. Everything else defaults to respecting the
  // opt-out, so forgetting the flag fails by not sending.
  if (!transactional) {
    requireUnsubscribe(config)
    const blocked = await suppressed(msg.to)
    // Every recipient, not some. A message to three people where one has opted
    // out is not two thirds acceptable.
    if (blocked.length) return { skipped: true, reason: 'opted out', optedOut: blocked }
  }
  if (dryRun) return { dryRun: true, to: msg.to, subject: msg.subject }

  const provider = await resolveProvider(config)
  const res = await provider.send(msg, providerContext(provider.name))
  // Same rule as the batch path: only a confirmed send is written to the ledger,
  // because a row here is a promise never to try again.
  if (!res?.id) throw new Error('mail: provider returned no id — treating this as unsent')
  if (once && recordable(provider)) await recordSend(once.kind, once.key, res.id)
  return { id: res.id, to: msg.to, provider: provider.name }
}

/**
 * Send many. Uses the provider's batch endpoint where it has one.
 *
 * Each message may carry its own `once` — filtered before sending, so a partial
 * failure re-runs cleanly and nobody is emailed twice.
 */
export async function sendBatch(messages, { dryRun = false } = {}) {
  const config = await loadMailConfig()
  // A batch is never a reply to something one person just did, so there is no
  // transactional exemption to consider here — it simply must be leavable.
  requireUnsubscribe(config)
  const blocked = await optedOut()
  const prepared = []
  const skipped = []
  const suppressedList = []
  for (const m of messages) {
    const msg = normalise(m, config)
    const out = [].concat(msg.to).filter((a) => blocked.has(String(a).toLowerCase()))
    if (out.length) { suppressedList.push(...out); continue }
    // `once.covers` (the subjects this message carries) makes the ledger row a
    // record of what was mailed, not just that something was: an address whose
    // earlier email lacked one of them is sent again, a "top-up".
    let topUp = false
    if (m.once) {
      const prior = await alreadySent(m.once.kind, m.once.key)
      if (prior && (!m.once.covers || coversAll(prior, m.once.covers))) { skipped.push(m.once.key); continue }
      topUp = Boolean(prior)
    }
    prepared.push({ msg, once: m.once, topUp })
  }
  // The suppressed count is reported on every path, never swallowed. A run that
  // quietly mails forty of fifty-two and says "40 sent" is the shape of report
  // this codebase exists to prevent: the number is true and the picture is not.
  if (dryRun) return { dryRun: true, provider: providerName(config), would: prepared.length, skipped: skipped.length,
    topUps: prepared.filter((p) => p.topUp).length,
    optedOut: suppressedList.length,
    recipients: prepared.map((p) => p.msg.to.join(', ')) }
  if (!prepared.length) {
    return { sent: 0, provider: providerName(config), skipped: skipped.length, optedOut: suppressedList.length, failed: [] }
  }

  const provider = await resolveProvider(config)
  const ctx = providerContext(provider.name)
  let results = []
  let stopped = null
  let failure = null
  if (provider.sendBatch) {
    try {
      results = await provider.sendBatch(prepared.map((p) => p.msg), ctx)
    } catch (err) {
      // A BATCH THAT FAILED HALFWAY STILL SENT THE FIRST HALF.
      //
      // Providers chunk at 100 and used to throw straight out of that loop,
      // taking every confirmed id with them. The caller saw only an exception,
      // wrote no ledger rows, and the retry mailed those people a second time —
      // the ledger's one job, undone by an error path that looked like caution.
      // The partial result now travels on the error; anything past it is
      // reported as unattempted, exactly as the one-at-a-time path below does.
      results = Array.isArray(err?.results) ? err.results : []
      if (err?.name === 'RateLimited' && err.scope === 'quota') stopped = err
      // Not a quota, and not something to swallow: the run ended early for a
      // reason worth naming. Recorded rather than rethrown, because throwing
      // here would discard the ids we just went to the trouble of keeping.
      else failure = err
    }
  } else {
    for (const p of prepared) {
      try {
        results.push(await provider.send(p.msg, ctx))
      } catch (err) {
        // A quota ends the run. Carrying on would throw once per remaining
        // recipient and tell us nothing we do not already know.
        if (err?.name === 'RateLimited' && err.scope === 'quota') { stopped = err; break }
        results.push({ id: null, error: String(err?.message || err) })
      }
    }
  }

  // THE LEDGER RECORDS WHAT WENT, NOT WHAT WAS ATTEMPTED.
  //
  // This used to write a row for every prepared message and return
  // `sent: prepared.length` without looking at a single result. Two things went
  // wrong at once: the count was a claim rather than an observation, and — far
  // worse — a message that never left was written into a table whose whole
  // purpose is to stop it being sent again. The person does not get the email,
  // and the guard that exists to protect them guarantees they never will.
  //
  // So an id is the only evidence accepted. No id, no row, and the address comes
  // back in `failed` where a re-run will pick it up.
  const sent = []
  const failed = []
  for (let i = 0; i < results.length; i++) {
    const p = prepared[i]
    if (results[i]?.id) {
      if (p.once && recordable(provider)) await recordSend(p.once.kind, p.once.key, results[i].id, p.once.covers)
      sent.push(p.msg.to.join(', '))
    } else {
      failed.push({ to: p.msg.to.join(', '), error: results[i]?.error || 'no id returned by provider' })
    }
  }
  // Anything the run never reached, because a quota or an error stopped it.
  const unattempted = prepared.slice(results.length).map((p) => p.msg.to.join(', '))

  return {
    sent: sent.length,
    provider: provider.name,
    skipped: skipped.length,
    optedOut: suppressedList.length,
    failed,
    ...(unattempted.length ? { unattempted } : {}),
    ...(stopped ? { stoppedBy: 'quota', retryAt: stopped.retryAt } : {}),
    // Named, not swallowed. A run that stopped early with people still waiting
    // must say so in the object the caller reads, or `sent: 40` is the whole
    // story it tells and the other twelve are invisible.
    ...(failure ? { stoppedBy: 'error', error: String(failure?.message || failure) } : {}),
  }
}
