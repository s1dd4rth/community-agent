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
import { recordSend, alreadySent } from './sends.js'
import * as consoleProvider from './providers/console.js'
import * as resendProvider from './providers/resend.js'
import * as smtpProvider from './providers/smtp.js'

const PROVIDERS = { console: consoleProvider, resend: resendProvider, smtp: smtpProvider }

// Which environment variable holds the key depends on which provider is
// sending. This read RESEND_API_KEY unconditionally, which was correct while
// Resend was the only provider with a key and quietly wrong the moment it was
// not: a second HTTP provider would be handed Resend's key and come back 401,
// which in a log is indistinguishable from a bad token of its own.
const KEYS = { resend: 'RESEND_API_KEY' }

function providerContext(provider) {
  return {
    apiKey: KEYS[provider] ? process.env[KEYS[provider]] : undefined,
    smtp: {
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || undefined,
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      secure: process.env.SMTP_SECURE === 'true',
    },
  }
}

async function resolveProvider(config) {
  const want = process.env.MAIL_PROVIDER || config.mail.provider
  const p = PROVIDERS[want]
  if (!p) throw new Error(`Unknown mail provider "${want}". Use one of: ${Object.keys(PROVIDERS).join(', ')}`)
  // Refusing to fall back silently. A provider that quietly becomes `console`
  // because a key is missing looks exactly like a successful send, and you find
  // out when somebody asks why they never got the email.
  const key = KEYS[want]
  if (key && !process.env[key]) {
    throw new Error(`mail.provider is "${want}" but ${key} is not set. Set it, or use MAIL_PROVIDER=console.`)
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

  return {
    ...message,
    to,
    subject,
    cc: [].concat(message.cc || []).filter(Boolean),
    from: message.from || config.mail.from,
    replyTo: message.replyTo || config.mail.replyTo,
    ...(message.inReplyTo ? {
      references: message.references || message.inReplyTo,
    } : {}),
  }
}

/**
 * Send one message.
 *
 * Pass `once: { kind, key }` to make it idempotent — the same (kind, key) will
 * never be sent twice, whatever calls it or how often.
 */
export async function send(message, { once, dryRun = false } = {}) {
  // The mail block alone, validated strictly. Sending does not need the rest of
  // an event config to exist — see loadMailConfig().
  const config = await loadMailConfig()
  const msg = normalise(message, config)

  if (once) {
    const prior = await alreadySent(once.kind, once.key)
    if (prior) return { skipped: true, reason: 'already sent', sentAt: prior.sent_at, id: prior.provider_id }
  }
  if (dryRun) return { dryRun: true, to: msg.to, subject: msg.subject }

  const provider = await resolveProvider(config)
  const res = await provider.send(msg, providerContext(provider.name))
  // Same rule as the batch path: only a confirmed send is written to the ledger,
  // because a row here is a promise never to try again.
  if (!res?.id) throw new Error('mail: provider returned no id — treating this as unsent')
  if (once) await recordSend(once.kind, once.key, res.id)
  return { id: res.id, to: msg.to }
}

/**
 * Send many. Uses the provider's batch endpoint where it has one.
 *
 * Each message may carry its own `once` — filtered before sending, so a partial
 * failure re-runs cleanly and nobody is emailed twice.
 */
export async function sendBatch(messages, { dryRun = false } = {}) {
  const config = await loadMailConfig()
  const prepared = []
  const skipped = []
  for (const m of messages) {
    const msg = normalise(m, config)
    if (m.once && await alreadySent(m.once.kind, m.once.key)) { skipped.push(m.once.key); continue }
    prepared.push({ msg, once: m.once })
  }
  if (dryRun) return { dryRun: true, would: prepared.length, skipped: skipped.length,
    recipients: prepared.map((p) => p.msg.to.join(', ')) }
  if (!prepared.length) return { sent: 0, skipped: skipped.length, failed: [] }

  const provider = await resolveProvider(config)
  const ctx = providerContext(provider.name)
  let results = []
  let stopped = null
  if (provider.sendBatch) {
    results = await provider.sendBatch(prepared.map((p) => p.msg), ctx)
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
      if (p.once) await recordSend(p.once.kind, p.once.key, results[i].id)
      sent.push(p.msg.to.join(', '))
    } else {
      failed.push({ to: p.msg.to.join(', '), error: results[i]?.error || 'no id returned by provider' })
    }
  }
  // Anything the run never reached, because a quota stopped it.
  const unattempted = prepared.slice(results.length).map((p) => p.msg.to.join(', '))

  return {
    sent: sent.length,
    skipped: skipped.length,
    failed,
    ...(unattempted.length ? { unattempted } : {}),
    ...(stopped ? { stoppedBy: 'quota', retryAt: stopped.retryAt } : {}),
  }
}
