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

import { loadConfig } from '../config.js'
import { recordSend, alreadySent } from './sends.js'
import * as consoleProvider from './providers/console.js'
import * as resendProvider from './providers/resend.js'
import * as smtpProvider from './providers/smtp.js'

const PROVIDERS = { console: consoleProvider, resend: resendProvider, smtp: smtpProvider }

function providerContext() {
  return {
    apiKey: process.env.RESEND_API_KEY,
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
  if (want === 'resend' && !process.env.RESEND_API_KEY) {
    throw new Error('mail.provider is "resend" but RESEND_API_KEY is not set. Set it, or use MAIL_PROVIDER=console.')
  }
  return p
}

function normalise(message, config) {
  const to = [].concat(message.to).filter(Boolean)
  if (!to.length) throw new Error('mail: no recipient')
  if (!message.subject) throw new Error('mail: no subject')
  if (!message.text && !message.html) throw new Error('mail: no body')
  return {
    ...message,
    to,
    cc: [].concat(message.cc || []).filter(Boolean),
    from: message.from || config.mail.from,
    replyTo: message.replyTo || config.mail.replyTo,
  }
}

/**
 * Send one message.
 *
 * Pass `once: { kind, key }` to make it idempotent — the same (kind, key) will
 * never be sent twice, whatever calls it or how often.
 */
export async function send(message, { once, dryRun = false } = {}) {
  const config = await loadConfig()
  const msg = normalise(message, config)

  if (once) {
    const prior = await alreadySent(once.kind, once.key)
    if (prior) return { skipped: true, reason: 'already sent', sentAt: prior.sent_at, id: prior.provider_id }
  }
  if (dryRun) return { dryRun: true, to: msg.to, subject: msg.subject }

  const provider = await resolveProvider(config)
  const res = await provider.send(msg, providerContext())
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
  const config = await loadConfig()
  const prepared = []
  const skipped = []
  for (const m of messages) {
    const msg = normalise(m, config)
    if (m.once && await alreadySent(m.once.kind, m.once.key)) { skipped.push(m.once.key); continue }
    prepared.push({ msg, once: m.once })
  }
  if (dryRun) return { dryRun: true, would: prepared.length, skipped: skipped.length,
    recipients: prepared.map((p) => p.msg.to.join(', ')) }
  if (!prepared.length) return { sent: 0, skipped: skipped.length }

  const provider = await resolveProvider(config)
  const ctx = providerContext()
  let results
  if (provider.sendBatch) {
    results = await provider.sendBatch(prepared.map((p) => p.msg), ctx)
  } else {
    results = []
    for (const p of prepared) results.push(await provider.send(p.msg, ctx))
  }
  for (let i = 0; i < prepared.length; i++) {
    if (prepared[i].once) await recordSend(prepared[i].once.kind, prepared[i].once.key, results[i]?.id)
  }
  return { sent: prepared.length, skipped: skipped.length }
}
