// Public: the fingerprint of the badge signing key.
//
// Deliberately unauthenticated, and safe to be. It is an HMAC of a fixed
// string, so it reveals nothing about the key and cannot be replayed as one —
// its only use is comparison, by anyone about to sign links they want this
// server to accept.
//
// It is public because the moment it needs a credential is the moment nobody
// runs the check. The failure it exists to catch — a sender holding a different
// key from the verifier — is silent, produces well-formed output, and is only
// noticed by the people it fails. Making the check free is the point.
import { get, json } from '../router.js'
import { keyFingerprint, isConfigured } from '../../badges.js'

get('/api/signing-key', async () => json({
  ok: true,
  configured: isConfigured(),
  // null when unconfigured, which is itself the answer to "why is nothing working".
  fingerprint: keyFingerprint(),
}))
