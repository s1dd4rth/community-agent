// Catch the typo before it becomes a bounce. THE ONE typo checker: every
// sign-up path (the JSON API and the server-rendered form) calls checkEmail.
//
// At DevFest, addresses ending ".con" bounced the attendees' passes and nobody
// found out until the day. This is the cheap, deterministic first line: a fixed
// list of the typos that actually happened, offered as a question. It guesses,
// so it never rewrites anything; the caller asks the person.
//
// After the explicit rules, a near miss on a known provider is offered too (the
// list is COMMON, or `domains` from site.emailDomains).
//
// Rules apply to the END of the domain, or to a whole known-wrong domain. A
// valid domain that merely contains the same letters (conference.org) is left
// alone. The local part is preserved exactly; only the domain is lowercased.
import { shape } from './email.js'

// Whole-domain misspellings.
const DOMAINS = {
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com', 'gmail.co': 'gmail.com',
  'yahooo.com': 'yahoo.com', 'yaho.com': 'yahoo.com',
  'hotmial.com': 'hotmail.com', 'outlok.com': 'outlook.com',
}

// Ending typos, [wrong, right]. `.om` is a real TLD (Oman), so it is only a
// typo after a common provider's name; a real Omani domain is never flagged.
const TLDS = [['.con', '.com'], ['.cmo', '.com'], ['.comm', '.com'], ['.co.in.', '.co.in']]
const PROVIDERS_OM = ['gmail', 'yahoo', 'hotmail', 'outlook']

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
// of them. Override it with `site.emailDomains` in the config; see checkEmail().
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
function nearMiss(email, domains) {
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
 * @param {string} address
 * @param {{ domains?: string[] }} [opts] providers for the near-miss check
 *   (site.emailDomains). Whole-domain misspelling rules are the built-in
 *   community default and are skipped when a list is given; the TLD rules
 *   (.con, .cmo ...) are universal and always apply.
 * @returns {{ ok: boolean, suggestion?: string, reason?: 'syntax' | 'typo' }}
 */
export function checkEmail(address, { domains } = {}) {
  const e = String(address || '').trim()
  const at = e.lastIndexOf('@')
  const local = e.slice(0, at)
  const domain = e.slice(at + 1).toLowerCase()
  if (at > 0) {
    const fixed = fix(domain, !domains)
    if (fixed && fixed !== domain && shape(`${local}@${fixed}`)) {
      return { ok: false, reason: 'typo', suggestion: `${local}@${fixed}` }
    }
  }
  if (!shape(e)) return { ok: false, reason: 'syntax' }
  const near = nearMiss(e, domains ?? COMMON)
  return near ? { ok: false, reason: 'typo', suggestion: near } : { ok: true }
}

function fix(domain, builtinDomains) {
  if (builtinDomains && DOMAINS[domain]) return DOMAINS[domain]
  for (const [bad, good] of TLDS) {
    if (domain.endsWith(bad) && domain.length > bad.length) return domain.slice(0, -bad.length) + good
  }
  const m = domain.match(/^([a-z]+)\.om$/)
  if (m && PROVIDERS_OM.includes(m[1])) return `${m[1]}.com`
  return null
}
