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

// ── scoped signatures ───────────────────────────────────────────────────────
//
// sign() above puts an HMAC of the bare code on a badge. Everything signed that
// way is interchangeable: a signature is a statement about a STRING, not about
// what the holder may do with it. That is fine while there is only one thing to
// do with it, and stops being fine the moment a second thing exists.
//
// Two reasons this needed its own scope rather than reusing sign():
//
//   A BADGE LIES FACE UP FOR TWO DAYS. That is a deliberate property — the QR
//   carries no secret because the card is public. If the badge signature also
//   let you act for the team, then photographing somebody's lanyard across a
//   table would let you rewrite their proposal. Anyone who has run an event
//   knows how many badges end up face up on a table.
//
//   PARTICIPANT AND TEAM CODES ARE ONLY ACCIDENTALLY DISTINCT. Both are
//   `${prefix}-${digits}` with a configurable prefix, kept apart today by
//   nothing but zero-padding width — 4 for people, 3 for teams. Nothing
//   enforces it and no test would fail if it changed. Signing the bare string
//   means a collision silently turns one credential into the other.
//
// So the scope goes INSIDE the HMAC. A signature made for 'team' cannot be
// presented as a badge and a badge cannot be presented as a team credential,
// whatever the codes happen to look like.
//
// Sixteen hex rather than eight: a badge is checked by a human at a desk and
// guessing one gains you a lunch, so 32 bits is proportionate. A team
// credential writes to the record the whole event is judged on, and links like
// these live in inboxes and browser histories for months. 64 bits costs nothing
// and removes the question.
const scopedDigest = (scope, code) =>
  createHmac('sha256', secret())
    .update(`${scope}/v1:${String(code).toUpperCase()}`)
    .digest('hex')

export function signScoped(scope, code) {
  if (!scope) throw new Error('signScoped needs a scope')
  const key = secret()
  if (key.length < 16) {
    throw new Error('BADGE_SECRET must be set to at least 16 characters before links can be signed. It must NOT be the same value as your admin token.')
  }
  return scopedDigest(scope, code).slice(0, 16)
}

export function verifyScoped(scope, code, sig) {
  if (!scope || !code || !sig || !isConfigured()) return false
  const want = Buffer.from(signScoped(scope, code))
  const got = Buffer.from(String(sig).toLowerCase())
  return want.length === got.length && timingSafeEqual(want, got)
}

/**
 * A public name for the signing key. Not the key, and not reversible to it —
 * an HMAC of a fixed string, truncated.
 *
 * This exists because "is the secret set?" is the wrong question. The failure
 * worth preventing is two processes that each hold a perfectly good secret and
 * hold DIFFERENT ones: a sender on a laptop, and the server that will verify
 * what it signed. Both sign happily, both look configured, every signature is
 * well formed — and every link is rejected. No local check can see it, because
 * locally nothing is wrong.
 *
 * A fingerprint lets the two ends compare keys over an ordinary HTTP response
 * without either of them revealing anything.
 */
export function keyFingerprint() {
  const key = secret()
  if (key.length < 16) return null
  return createHmac('sha256', key).update('badge-key-fingerprint/v1').digest('hex').slice(0, 12)
}

/** The URL a badge QR encodes. No token on it — a card lies face up for two days. */
export const badgeUrl = (site, code) => `${site.replace(/\/$/, '')}/scan?c=${encodeURIComponent(code)}&s=${sign(code)}`

/**
 * The link a participant uses to act for their team.
 *
 * Emailed, never printed. Signed under the 'team' scope, so it is a different
 * value from the same person's badge signature and cannot be derived from one.
 */
export const teamUrl = (site, code) =>
  `${site.replace(/\/$/, '')}/team?c=${encodeURIComponent(code)}&s=${signScoped('team', code)}`

// TO PRINT A RUN OF BADGES, use badgeUrlsFor() from ./links.js — it checks the
// signing key against the running service before it returns anything. It lives
// there rather than here so that badges.js depends on nothing: this module is
// the bottom of the stack, and a cycle between it and links.js would work but
// would be a poor thing to hand someone forking the code.

export const newStationToken = () => randomBytes(24).toString('hex')
