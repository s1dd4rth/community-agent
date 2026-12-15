// I6. The demo prints its admin token on the tour and signs links with the
// badge secret. Started in a project that had run `init`, it used .env's real
// ADMIN_TOKEN and BADGE_SECRET (`||=`), publishing the one and signing with the
// other, and kept a real MAIL_PROVIDER. Booted for real here, as `npm run demo`
// does, with real-looking values in the environment.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { applyDemoEnv, DEMO_ADMIN_TOKEN, DEMO_BADGE_SECRET } from '../lib/demo.js'

const REAL = {
  ADMIN_TOKEN: 'real-admin-token-from-init-0123456789',
  BADGE_SECRET: 'real-badge-secret-from-init-0123456789',
  MAIL_PROVIDER: 'resend',
  RESEND_API_KEY: 're_real_key',
}

test('I6: applyDemoEnv replaces real credentials and the mail provider, it does not keep them', () => {
  const env = applyDemoEnv({ ...REAL })
  assert.equal(env.ADMIN_TOKEN, DEMO_ADMIN_TOKEN)
  assert.equal(env.BADGE_SECRET, DEMO_BADGE_SECRET)
  assert.equal(env.MAIL_PROVIDER, 'console')
  assert.notEqual(DEMO_ADMIN_TOKEN, REAL.ADMIN_TOKEN)
})

test('I6: `npm run demo` with a real .env in the environment uses the demo values', async () => {
  const port = 40000 + Math.floor(Math.random() * 20000)
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, ...REAL, DEMO_MODE: '1', PORT: String(port), COMMUNITY_CONFIG: 'community.config.example.js' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  try {
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error(`server did not start:\n${out}`)), 30000)
      const seen = (d) => { out += d; if (out.includes('/api/ops')) { clearTimeout(timer); ok() } }
      child.stdout.on('data', seen)
      child.stderr.on('data', (d) => { out += d })
      child.once('exit', (code) => { clearTimeout(timer); fail(new Error(`server exited ${code}:\n${out}`)) })
    })
    const tour = await (await fetch(`http://127.0.0.1:${port}/`)).text()
    assert.ok(tour.includes(DEMO_ADMIN_TOKEN), 'the tour shows the demo token')
    assert.ok(!tour.includes(REAL.ADMIN_TOKEN), 'and never the real one')
    assert.ok(!out.includes(REAL.ADMIN_TOKEN))

    const ops = (token) => fetch(`http://127.0.0.1:${port}/api/ops`, { headers: { authorization: `Bearer ${token}` } })
    assert.equal((await ops(REAL.ADMIN_TOKEN)).status, 401, 'the real token opens nothing in the demo')
    assert.notEqual((await ops(DEMO_ADMIN_TOKEN)).status, 401)
  } finally {
    child.kill('SIGTERM')
  }
})
