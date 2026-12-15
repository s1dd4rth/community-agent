// Catch the typo before it becomes a bounce.
//
// At DevFest, addresses ending ".con" bounced the attendees' passes and nobody
// found out until the day. This is the cheap, deterministic first line: a fixed
// list of the typos that actually happened, offered as a question. It guesses,
// so it never rewrites anything; the caller asks the person.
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

/**
 * @returns {{ ok: boolean, suggestion?: string, reason?: 'syntax' | 'typo' }}
 */
export function checkEmail(address) {
  const e = String(address || '').trim()
  const at = e.lastIndexOf('@')
  const local = e.slice(0, at)
  const domain = e.slice(at + 1).toLowerCase()
  // A trailing dot makes shape() fail, but it is a typo we can name, so look
  // for typos first and fall back to syntax only when none applies.
  const fixed = fix(domain)
  if (at > 0 && fixed && fixed !== domain) {
    const suggestion = `${local}@${fixed}`
    if (shape(suggestion)) return { ok: false, reason: 'typo', suggestion }
  }
  return shape(e) ? { ok: true } : { ok: false, reason: 'syntax' }
}

function fix(domain) {
  if (DOMAINS[domain]) return DOMAINS[domain]
  for (const [bad, good] of TLDS) {
    if (domain.endsWith(bad) && domain.length > bad.length) return domain.slice(0, -bad.length) + good
  }
  const m = domain.match(/^([a-z]+)\.om$/)
  if (m && PROVIDERS_OM.includes(m[1])) return `${m[1]}.com`
  return null
}
