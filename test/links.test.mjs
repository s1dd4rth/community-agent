// Pre-flight for signed links.
//
// Every test here is a version of the same afternoon: 256 links, all signed
// correctly, all rejected, because the signing process and the verifying
// process held different keys. The point of these is that a check which passes
// locally is not evidence of anything.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const GOOD = 'a-badge-secret-of-sufficient-length'
const OTHER = 'a-different-secret-entirely-also-long'

const withSecret = async (value, fn) => {
  const before = process.env.BADGE_SECRET
  if (value === null) delete process.env.BADGE_SECRET
  else process.env.BADGE_SECRET = value
  try { return await fn() } finally {
    if (before === undefined) delete process.env.BADGE_SECRET
    else process.env.BADGE_SECRET = before
  }
}

const reply = (status, body = {}) => ({
  ok: status < 400,
  status,
  json: async () => body,
})

test('a fingerprint identifies the key without revealing it', async () => {
  const { keyFingerprint } = await import('../lib/badges.js')
  const a = await withSecret(GOOD, () => keyFingerprint())
  const b = await withSecret(GOOD, () => keyFingerprint())
  const c = await withSecret(OTHER, () => keyFingerprint())
  assert.equal(a, b, 'same key, same fingerprint')
  assert.notEqual(a, c, 'different key, different fingerprint')
  assert.ok(!GOOD.includes(a) && a.length === 12)
})

test('an unset secret has no fingerprint at all', async () => {
  const { keyFingerprint } = await import('../lib/badges.js')
  assert.equal(await withSecret(null, () => keyFingerprint()), null)
})

test('THE BUG: a mismatched key is caught before anything is sent', async () => {
  const { preflightSigning, SigningMismatch } = await import('../lib/links.js')
  const { keyFingerprint } = await import('../lib/badges.js')
  const serverPrint = await withSecret(OTHER, () => keyFingerprint())

  await withSecret(GOOD, async () => {
    // The server is perfectly healthy and would happily accept ITS own links.
    const fetchImpl = async (url) => (String(url).includes('/api/signing-key')
      ? reply(200, { ok: true, configured: true, fingerprint: serverPrint })
      : reply(401, { ok: false, error: 'bad_link' }))

    await assert.rejects(
      () => preflightSigning({ site: 'https://example.test', probeCode: 'P-0001', fetchImpl }),
      (e) => {
        assert.equal(e.name, 'SigningMismatch')
        assert.match(e.message, /DIFFERENT keys/)
        return true
      },
    )
  })
})

test('a matching key and a working link passes', async () => {
  const { preflightSigning } = await import('../lib/links.js')
  const { keyFingerprint } = await import('../lib/badges.js')

  await withSecret(GOOD, async () => {
    const print = keyFingerprint()
    const fetchImpl = async (url) => (String(url).includes('/api/signing-key')
      ? reply(200, { ok: true, configured: true, fingerprint: print })
      : reply(200, { ok: true, name: 'Someone' }))
    const res = await preflightSigning({ site: 'https://example.test', probeCode: 'P-0001', fetchImpl })
    assert.deepEqual(res, { ok: true, fingerprint: print })
  })
})

test('a rejected link fails even when the fingerprint endpoint is missing', async () => {
  // Older deployments have no /api/signing-key. The round-trip is what carries
  // the check then, and it must still refuse.
  const { preflightSigning } = await import('../lib/links.js')
  await withSecret(GOOD, async () => {
    const fetchImpl = async (url) => (String(url).includes('/api/signing-key')
      ? reply(404, {})
      : reply(401, { ok: false }))
    await assert.rejects(
      () => preflightSigning({ site: 'https://example.test', probeCode: 'P-0001', fetchImpl }),
      /rejected a link signed by this process/,
    )
  })
})

test('an unknown probe code is reported as a caller mistake, not a key mismatch', async () => {
  const { preflightSigning } = await import('../lib/links.js')
  const { keyFingerprint } = await import('../lib/badges.js')
  await withSecret(GOOD, async () => {
    const print = keyFingerprint()
    const fetchImpl = async (url) => (String(url).includes('/api/signing-key')
      ? reply(200, { fingerprint: print })
      : reply(404, { ok: false, error: 'unknown' }))
    await assert.rejects(
      () => preflightSigning({ site: 'https://example.test', probeCode: 'NOPE', fetchImpl }),
      /not a known code/,
    )
  })
})

test('no secret at all is refused with the reason', async () => {
  const { preflightSigning } = await import('../lib/links.js')
  await withSecret(null, async () => {
    await assert.rejects(
      () => preflightSigning({ site: 'https://example.test', probeCode: 'P-0001', fetchImpl: async () => reply(200) }),
      /BADGE_SECRET is not set in this process/,
    )
  })
})

test('linksFor hands back nothing when the pre-flight fails', async () => {
  // The guarantee that matters: not "it warns", but that no caller can end up
  // holding links it has been told are broken.
  const { linksFor } = await import('../lib/feedback.js')
  const { keyFingerprint } = await import('../lib/badges.js')
  const serverPrint = await withSecret(OTHER, () => keyFingerprint())

  await withSecret(GOOD, async () => {
    const fetchImpl = async (url) => (String(url).includes('/api/signing-key')
      ? reply(200, { fingerprint: serverPrint })
      : reply(401, {}))
    await assert.rejects(
      () => linksFor('https://example.test', ['P-0001', 'P-0002', 'P-0003'], { fetchImpl }),
      /DIFFERENT keys/,
    )
  })
})

test('linksFor returns a link per code once the check passes', async () => {
  const { linksFor } = await import('../lib/feedback.js')
  const { keyFingerprint } = await import('../lib/badges.js')
  await withSecret(GOOD, async () => {
    const print = keyFingerprint()
    const fetchImpl = async (url) => (String(url).includes('/api/signing-key')
      ? reply(200, { fingerprint: print })
      : reply(200, { ok: true }))
    const out = await linksFor('https://example.test', ['P-0001', 'P-0002'], { fetchImpl })
    assert.equal(out.length, 2)
    assert.match(out[0].url, /\/feedback\?c=P-0001&s=[0-9a-f]{8}$/)
  })
})
