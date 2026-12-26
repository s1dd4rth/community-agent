// Is this address going to work?
//
// A REGEX IS THE LEAST USEFUL PART OF THIS. The addresses that cause trouble at
// an event are not malformed, they are wrong: gmial.com, a .con at the end, a
// domain that does not exist. Every one of those passes any regex you would be
// willing to ship, and every one of them bounces silently days later, by which
// time the person is not thinking about your event.
//
// So there are three checks, in increasing order of how much they can tell you:
//
//   1. SHAPE. Deliberately permissive. Real addresses are stranger than people
//      expect, and rejecting a valid one is a worse failure than accepting a
//      typo: the typo bounces and is visible, the rejection just loses somebody
//      quietly and they never tell you.
//   2. A LIKELY TYPO in a well-known domain, offered as a question rather than
//      a correction. We are guessing, and a form that silently rewrites what
//      somebody typed is worse than one that asks.
//   3. WHETHER THE DOMAIN CAN RECEIVE MAIL AT ALL. This is the only check here
//      that asks rather than guesses.
import { promises as dns } from 'node:dns'

// An explicit seam, the same one lib/db.js uses and for the same reason: a test
// suite that makes live DNS queries is slow, fails on a train, and quietly
// tests the resolver rather than the code.
let override = null
export function _setResolverForTests(r) { override = r }
export const _resetResolverForTests = () => { override = null }

// One @, something either side, a dot in the domain, no whitespace, no
// consecutive or edge dots. Everything else is somebody else's business:
// plus-addressing, apostrophes and long TLDs are all legitimate.
const SHAPE = /^[^\s@,;:<>()[\]\\"]+@[^\s@.,;:<>()[\]\\"]+(\.[^\s@.,;:<>()[\]\\"]+)+$/

export function shape(email) {
  const e = String(email || '').trim()
  if (!e || e.length > 254) return false
  if (e.includes('..')) return false
  const [local, domain] = e.split('@').length === 2 ? e.split('@') : []
  if (!local || !domain || local.length > 64) return false
  if (local.startsWith('.') || local.endsWith('.')) return false
  // PER LABEL, not per domain. Checking only the whole string let "b-.com"
  // through: the hyphen is at the end of a label, and the domain itself ends
  // in "com". A label cannot start or end with a hyphen or be empty.
  const labels = domain.split('.')
  if (labels.some((l) => !l || l.startsWith('-') || l.endsWith('-') || l.length > 63)) return false
  // A two-letter minimum on the last label rules out a trailing dot and a
  // single-character TLD without pretending to know the full list.
  if (labels[labels.length - 1].length < 2) return false
  return SHAPE.test(e)
}

/**
 * Can this domain receive mail at all?
 *
 * FAILS OPEN, and that is the important part. A DNS timeout, a rate limit or a
 * resolver having a bad minute must never cost somebody their seat: this
 * returns true unless the domain definitively has nowhere to deliver to.
 *
 * No MX record is not on its own an answer. Mail falls back to the A record
 * when a domain has no MX, which small self-hosted domains still rely on, so
 * both are checked before anything is refused.
 */
export async function deliverable(email, { resolver = override ?? dns, timeoutMs = 2500 } = {}) {
  const domain = String(email || '').split('@')[1]
  if (!domain) return { ok: false, reason: 'no_domain' }

  // ONE DEADLINE ACROSS BOTH LOOKUPS, not one each. These run in sequence, so
  // a timeout applied per lookup meant the real ceiling was twice the number
  // the argument names — 5s from a `timeoutMs` of 2500, on a request somebody
  // is waiting on. The remaining budget is what the second lookup gets.
  const deadline = Date.now() + timeoutMs

  // The timer is CLEARED once the race is settled. Left running it kept the
  // event loop alive for the rest of the timeout on every call: invisible in
  // tests, where the resolver is stubbed and returns at once, and the reason a
  // one-shot script sat for two and a half seconds after finishing its work.
  const within = (p) => {
    let timer
    const left = Math.max(0, deadline - Date.now())
    return Promise.race([
      p,
      new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), left) }),
    ]).finally(() => clearTimeout(timer))
  }

  try {
    const mx = await within(resolver.resolveMx(domain).catch((e) => e))
    if (mx === 'timeout') return { ok: true, reason: 'timeout' }
    if (Array.isArray(mx) && mx.length) return { ok: true, reason: 'mx' }

    const a = await within(resolver.resolve4(domain).catch((e) => e))
    if (a === 'timeout') return { ok: true, reason: 'timeout' }
    if (Array.isArray(a) && a.length) return { ok: true, reason: 'a_record' }

    // Only these two mean the domain genuinely cannot take mail. Every other
    // resolver error is our problem, not the registrant's.
    const code = (mx && mx.code) || (a && a.code)
    if (code === 'ENOTFOUND' || code === 'ENODATA') return { ok: false, reason: 'no_mail_exchanger' }
    return { ok: true, reason: 'unknown_error' }
  } catch {
    return { ok: true, reason: 'lookup_failed' }
  }
}
