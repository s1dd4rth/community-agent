// Pre-flight for signed links.
//
// THE FAILURE THIS PREVENTS. A script signed 256 feedback links on a laptop and
// sent them. Every one was rejected. The laptop had no BADGE_SECRET in its
// environment; the code of the day fell back to the admin token, which is a
// long, healthy-looking string, so signing succeeded and produced 256 perfectly
// well-formed signatures made with the wrong key. Nothing threw. Nothing warned.
// The endpoint had been tested — with a link the SERVER had generated — and it
// worked. The links that went out were made somewhere else, and nobody checked
// that the two agreed.
//
// It surfaced when somebody clicked one and said so.
//
// WHAT WOULD HAVE CAUGHT IT. Not a check that the secret is set: it was set, to
// something. Not a local sign-then-verify: the same wrong key does both halves
// and passes. The only thing that catches it is asking the process that will do
// the VERIFYING whether it agrees — before the send, not after.
//
// Two checks, cheapest first:
//
//   FINGERPRINTS MATCH. Both ends publish an HMAC of a fixed string. Same key,
//   same fingerprint. One request, no secrets crossing the wire, and it answers
//   the question directly rather than by inference.
//
//   A REAL LINK ROUND-TRIPS. Sign one and hand it to the live endpoint. This
//   covers everything the fingerprint cannot: a different signing algorithm, a
//   truncation length changed on one side, a code normalised to upper case here
//   and not there. Belt and braces, because the cost of being wrong is measured
//   in people.
//
// Call it before any bulk send of signed links, and refuse to send if it fails.
// A send that cannot be verified in advance is a send that gets verified by
// several hundred recipients.
import { sign, verify, keyFingerprint, isConfigured } from './badges.js'

export class SigningMismatch extends Error {
  constructor(message, detail = {}) {
    super(message)
    this.name = 'SigningMismatch'
    Object.assign(this, detail)
  }
}

/**
 * Check that links signed HERE will be accepted THERE.
 *
 * @param {object}   opts
 * @param {string}   opts.site        base URL of the running service
 * @param {string}   opts.probeCode   a real participant code to sign as a test
 * @param {string}   [opts.verifyPath] endpoint that validates a signed link
 * @param {function} [opts.fetchImpl]
 * @returns {Promise<{ok: true, fingerprint: string}>}
 * @throws  {SigningMismatch}
 */
export async function preflightSigning({
  site,
  probeCode,
  verifyPath = '/api/feedback',
  fetchImpl = fetch,
}) {
  if (!isConfigured()) {
    throw new SigningMismatch(
      'BADGE_SECRET is not set in this process, so any link it signs will be rejected. Set it to the same value the server uses.')
  }
  // A local sign→verify cannot catch a wrong key, but it does catch a broken
  // one — a signature this process will not accept from itself is a bug worth
  // failing on before anything reaches a person.
  const probe = String(probeCode || '').trim()
  if (!probe) throw new SigningMismatch('preflightSigning needs a real code to sign as a test')
  const sig = sign(probe)
  if (!verify(probe, sig)) {
    throw new SigningMismatch('this process cannot verify a signature it just made — sign() and verify() disagree')
  }

  const base = site.replace(/\/$/, '')
  const mine = keyFingerprint()

  // 1. Do we hold the same key?
  let theirs = null
  try {
    const r = await fetchImpl(`${base}/api/signing-key`)
    if (r.ok) theirs = (await r.json())?.fingerprint ?? null
  } catch {
    // Unreachable is not the same as mismatched; the round-trip below is the
    // check that matters, and it will report the failure in its own terms.
  }
  if (theirs && theirs !== mine) {
    throw new SigningMismatch(
      'this process and the server are signing with DIFFERENT keys — every link sent from here would be rejected. '
      + 'Set BADGE_SECRET locally to the value the server holds.',
      { local: mine, server: theirs },
    )
  }

  // 2. Does a real link actually work?
  const url = `${base}${verifyPath}?c=${encodeURIComponent(probe)}&s=${sig}`
  let res
  try {
    res = await fetchImpl(url)
  } catch (err) {
    throw new SigningMismatch(`could not reach ${base} to check a signed link: ${String(err?.message || err)}`)
  }
  if (res.status === 401 || res.status === 403) {
    throw new SigningMismatch(
      `the server rejected a link signed by this process (${res.status}). Nothing has been sent. `
      + 'The usual cause is BADGE_SECRET differing between the two.',
      { local: mine, server: theirs },
    )
  }
  // A 404 means the code is unknown to the server — the signature was accepted
  // and the probe is simply the wrong participant. That is a caller error, not
  // a signing failure, and saying so plainly saves an hour.
  if (res.status === 404) {
    throw new SigningMismatch(
      `the signature was accepted but "${probe}" is not a known code on ${base}. Pick a real one to probe with.`)
  }
  if (!res.ok) {
    throw new SigningMismatch(`unexpected ${res.status} from ${url} while checking signing`)
  }

  return { ok: true, fingerprint: mine }
}
