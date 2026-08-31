// The link at the bottom of the email.
//
// A list you cannot leave is not a list, it is a trap, and the difference is
// visible to exactly the people whose goodwill this community runs on.
//
// SIGNED, so the link cannot be forged. Without a signature anybody who worked
// out the shape of the URL could unsubscribe anybody else by editing an address
// in a query string — a stranger quietly removing people from a community's
// mail, with no account and no trace. The scope goes inside the HMAC, reusing
// signScoped for the reason it was written: a signature made for a badge must
// not be presentable as an unsubscribe, whatever the values happen to look like.
//
// THE ADDRESS IS IN THE URL, and that is a deliberate trade rather than an
// oversight. The alternative is a stored opaque token, which means a row per
// recipient per send and a lookup on a page that must work months later. The
// cost is that the address appears in the link — so the page it points at is
// noindex, sends no referrer, and loads no analytics script. Nothing about
// somebody leaving a mailing list should reach a third party.
import { signScoped, verifyScoped, isConfigured } from './badges.js'

const SCOPE = 'unsubscribe'

// base64url, so an address survives a query string without escaping and does
// not sit in a link in its plainest possible form.
const encode = (s) => Buffer.from(String(s).toLowerCase(), 'utf8').toString('base64url')
const decode = (s) => {
  try { return Buffer.from(String(s), 'base64url').toString('utf8').toLowerCase() } catch { return null }
}

/** Can we make a link at all? False when BADGE_SECRET is unset or too short. */
export const canSign = () => isConfigured()

/**
 * The unsubscribe URL for one address.
 *
 * @returns {string|null} null when nothing can be signed, so a caller can
 *   decide what that means. It means different things for a bulk send and for
 *   a reply to something somebody just did.
 */
export function unsubscribeUrl(email, siteUrl) {
  const who = String(email || '').trim().toLowerCase()
  if (!who || !siteUrl || !canSign()) return null
  return `${String(siteUrl).replace(/\/+$/, '')}/unsubscribe?e=${encode(who)}&s=${signScoped(SCOPE, who)}`
}

/**
 * Read a link back. Returns the address only if the signature is that address's.
 *
 * @returns {string|null}
 */
export function verifyUnsubscribe({ e, s }) {
  const who = decode(e)
  if (!who || !s) return null
  return verifyScoped(SCOPE, who, s) ? who : null
}

/**
 * The headers that make a mail client show its own unsubscribe button.
 *
 * RFC 8058 one-click. The pair matters: List-Unsubscribe alone gets a link,
 * and adding List-Unsubscribe-Post is what lets Gmail and Apple Mail offer the
 * button at the top of the message that most people actually use. Both Gmail
 * and Yahoo require this of bulk senders, and a button in the client is better
 * for everyone than a person marking the message as spam — which is the only
 * other one-click option they have.
 *
 * The mailto is listed second and deliberately included: a client that cannot
 * POST still has a way through, and so does a person reading raw headers.
 */
export function unsubscribeHeaders(email, siteUrl, replyTo) {
  const url = unsubscribeUrl(email, siteUrl)
  if (!url) return null
  const targets = [`<${url}>`]
  if (replyTo) targets.push(`<mailto:${replyTo}?subject=unsubscribe>`)
  return {
    'List-Unsubscribe': targets.join(', '),
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}
