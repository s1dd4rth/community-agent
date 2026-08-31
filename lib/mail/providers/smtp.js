// SMTP via nodemailer — the portable default. Anything with a mailbox can use
// this, which matters for a platform other people deploy: not everyone will
// sign up to a transactional provider to run one weekend event.
//
// nodemailer is imported lazily so it is not a hard dependency for anybody
// using resend or console.
export const name = 'smtp'
let transport = null

async function get({ smtp }) {
  if (transport) return transport
  let nodemailer
  try { nodemailer = (await import('nodemailer')).default } catch {
    throw new Error('mail.provider is "smtp" but nodemailer is not installed. Run: npm i nodemailer')
  }
  if (!smtp?.host) throw new Error('mail.provider is "smtp" but SMTP_HOST is not set.')
  transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port || 587,
    secure: smtp.secure ?? (smtp.port === 465),
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
  })
  return transport
}

export async function send(message, ctx) {
  const t = await get(ctx)
  const info = await t.sendMail({
    from: message.from,
    to: [].concat(message.to).join(', '),
    cc: message.cc?.length ? [].concat(message.cc).join(', ') : undefined,
    replyTo: message.replyTo,
    // Custom headers were dropped here, while the resend provider passes them
    // through. Nothing noticed because the only header anything set was for
    // threading a reply, and a reply that loses its thread still arrives — so
    // the one provider that silently ignored the argument looked identical to
    // the one that honoured it.
    ...(message.headers ? { headers: message.headers } : {}),
    subject: message.subject,
    text: message.text,
    html: message.html,
  })
  return { id: info.messageId }
}
