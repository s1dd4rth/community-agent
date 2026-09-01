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

// The domains this community's registrants actually use, including the Indian
// providers a generic list leaves out. Only used to spot a near miss.
// It has to include the REAL domains that sit one edit from a common one, or
// it corrects them into oblivion. mail.com is a genuine provider one letter
// from gmail.com, and yahoo.co.uk is one letter from yahoo.co.in: told "did
// you mean", both of those people would be being corrected out of their own
// address. Listing them here makes them known, so nothing is suggested.
//
// A DEFAULT, NOT A RULE. This list is one community's demographics written
// down, which is the right default for the people who wrote it and the wrong
// one for an adopter whose registrants are somewhere else entirely: a cohort
// on naver.com or web.de gets no help from it, and — worse — a provider that
// happens to sit two edits from gmail.com would be "corrected" for every one
// of them. Override it with `site.emailDomains` in the config; see suggest().
export const COMMON = [
  'gmail.com', 'googlemail.com', 'mail.com',
  'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'yahoo.co.uk', 'yahoo.com.au', 'ymail.com',
  'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'outlook.in', 'live.com', 'live.co.uk', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com',
  'aol.com', 'gmx.com', 'gmx.de', 'zoho.com', 'zohomail.com', 'rediffmail.com',
]

/** Levenshtein, bounded: anything past the cutoff is not a near miss. */
function distance(a, b, cutoff = 2) {
  if (Math.abs(a.length - b.length) > cutoff) return cutoff + 1
  let prev = [...Array(b.length + 1).keys()]
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      best = Math.min(best, row[j])
    }
    if (best > cutoff) return cutoff + 1
    prev = row
  }
  return prev[b.length]
}

/**
 * A domain the writer probably meant, or null.
 *
 * Returns a suggestion only for a NEAR miss on a domain we know. It will not
 * suggest anything for a company address, because it has no idea what that
 * company's domain should be and guessing at one would be worse than silence.
 *
 * @param domains The providers to measure against. Defaults to COMMON, which
 *   is one community's demographics; an adopter whose registrants live on
 *   other providers should pass their own. Whatever is passed must include the
 *   real domains that sit one edit from another one in the list, or those
 *   people get corrected out of their own address — that is the whole reason
 *   mail.com and yahoo.co.uk are in the default. An empty list suggests
 *   nothing, which is a safe way to switch this off.
 */
export function suggest(email, { domains = COMMON } = {}) {
  const e = String(email || '').trim().toLowerCase()
  const domain = e.split('@')[1]
  if (!domain || domains.includes(domain)) return null
  let best = null
  let bestD = 3
  for (const c of domains) {
    const d = distance(domain, c)
    if (d < bestD) { bestD = d; best = c }
  }
  // One edit is a typo. Two is a typo only on a longer domain, where two
  // transpositions are still plausible and a false suggestion is cheap.
  if (!best || bestD > 2 || (bestD === 2 && domain.length < 9)) return null
  return `${e.split('@')[0]}@${best}`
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
