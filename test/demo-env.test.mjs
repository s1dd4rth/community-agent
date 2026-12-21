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

// The Vercel entry never runs server.mjs, so it has to apply the demo env itself,
// and before anything reads it. Run in a child process because the env is read
// once, at import. The child prints what it sees; this process's env is untouched.
test('the Vercel entry with DEMO_MODE=1 uses the demo admin token and the console provider', async () => {
  const script = `
    const mod = await import('./api/index.js')
    const atImport = [process.env.ADMIN_TOKEN, process.env.BADGE_SECRET, process.env.MAIL_PROVIDER]
    const res = await mod.default(new Request('http://localhost/api/demo/state'))
    const body = await res.json()
    console.log(JSON.stringify({ atImport, admin: body.credentials?.admin, provider: process.env.MAIL_PROVIDER, secret: process.env.BADGE_SECRET, body: JSON.stringify(body) }))
  `
  const out = await new Promise((ok, fail) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, ...REAL, DEMO_MODE: '1', COMMUNITY_CONFIG: 'community.config.example.js' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.once('exit', (code) => (code === 0 ? ok(stdout) : fail(new Error(`child exited ${code}:\n${stderr}`))))
  })
  const seen = JSON.parse(out.trim().split('\n').pop())
  assert.deepEqual(seen.atImport, [DEMO_ADMIN_TOKEN, DEMO_BADGE_SECRET, 'console'], 'applied at import, before any request')
  assert.equal(seen.admin, DEMO_ADMIN_TOKEN)
  assert.equal(seen.provider, 'console')
  assert.equal(seen.secret, DEMO_BADGE_SECRET)
  assert.ok(!seen.body.includes(REAL.ADMIN_TOKEN) && !seen.body.includes(REAL.BADGE_SECRET))
})

// /demo/report belongs to the demo. Without DEMO_MODE the route is not registered, so it must
// answer exactly as any path that was never there. Run in a child process because DEMO_MODE is
// read once, at import.
test('without DEMO_MODE, /demo/report is answered as an unknown path is', async () => {
  const script = `
    delete process.env.DEMO_MODE
    process.env.COMMUNITY_CONFIG = 'community.config.example.js'
    const { handle } = await import('./lib/http/app.js')
    const get = async (p) => { const r = await handle(new Request('http://x.test' + p)); return { status: r.status, body: await r.text() } }
    console.log(JSON.stringify({ report: await get('/demo/report?event=x'), unknown: await get('/demo/nothing-here'), api: await get('/api/demo/report') }))
    process.exit(0)`
  const out = await new Promise((ok, fail) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, DEMO_MODE: '', DATABASE_URL: '', ADMIN_TOKEN: 'x', BADGE_SECRET: 'y' },
    })
    let o = ''
    child.stdout.on('data', (d) => { o += d })
    child.stderr.on('data', (d) => { o += d })
    child.once('exit', () => ok(o))
    child.once('error', fail)
  })
  const got = JSON.parse(out.trim().split('\n').pop())
  // Outside /api an unknown GET is answered by the app shell (the app's own not-found screen), so
  // "the same as an unknown path" is the whole claim: no report text, identical status and body.
  assert.deepEqual(got.report, got.unknown)
  assert.ok(!got.report.body.includes('Post-event report'))
  assert.deepEqual(got.api, { status: 404, body: JSON.stringify({ ok: false, error: 'not_found' }) })
})
