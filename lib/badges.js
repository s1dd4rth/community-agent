// Badge signing.
//
// THE SECRET IS ITS OWN. Never derived from an admin token, never shared with
// one. Badges are printed once and live for the whole event; if the signing key
// is the admin credential, rotating that credential mid-event invalidates every
// printed badge at a desk with four hundred people queuing. That nearly
// happened, and only didn't because the two were separated beforehand.
//
// Fails closed. An unset secret used to fall through to '' and sign happily,
// which produces signatures anyone can recompute — a check that looks like it
// works and doesn't.
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto'

const secret = () => process.env.BADGE_SECRET || ''

export const isConfigured = () => secret().length >= 16

export function sign(code) {
  const key = secret()
  if (key.length < 16) {
    throw new Error('BADGE_SECRET must be set to at least 16 characters before badges can be signed. It must NOT be the same value as your admin token.')
  }
  return createHmac('sha256', key).update(String(code).toUpperCase()).digest('hex').slice(0, 8)
}

export function verify(code, sig) {
  if (!code || !sig || !isConfigured()) return false
  const want = Buffer.from(sign(code))
  const got = Buffer.from(String(sig).toLowerCase())
  // Length check first: timingSafeEqual throws on a mismatch rather than
  // returning false, which would turn a bad badge into a 500.
  return want.length === got.length && timingSafeEqual(want, got)
}

/** The URL a badge QR encodes. No token on it — a card lies face up for two days. */
export const badgeUrl = (site, code) => `${site.replace(/\/$/, '')}/scan?c=${encodeURIComponent(code)}&s=${sign(code)}`

export const newStationToken = () => randomBytes(24).toString('hex')
