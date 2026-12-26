// New-build reload: the client's once-only check and the server's build id.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCheck } from '../src/lib/buildCheck.js'
import { readBuildId } from '../lib/build-id.js'

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) } }

test('a new build reloads once and only once', () => {
  const s = memory()
  assert.equal(buildCheck('aaa', 'bbb', s), 'reload')
  // After the reload the page IS build bbb; and even a page still on aaa will not loop.
  assert.equal(buildCheck('aaa', 'bbb', s), 'ok')
  assert.equal(buildCheck('bbb', 'bbb', s), 'ok')
  assert.equal(buildCheck('bbb', 'ccc', s), 'reload', 'the next build reloads again')
})

test('dev and missing ids never reload', () => {
  for (const [a, b] of [['dev', 'bbb'], ['aaa', 'dev'], [null, 'bbb'], ['aaa', null], ['aaa', '']]) {
    assert.equal(buildCheck(a, b, memory()), 'ok', `${a} vs ${b}`)
  }
})

test('blocked storage cannot cause a reload loop', () => {
  const broken = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  assert.equal(buildCheck('aaa', 'bbb', broken), 'ok')
})

test('the build id follows the built client, then BUILD_ID, then dev', () => {
  const dist = mkdtempSync(join(tmpdir(), 'dist-'))
  assert.equal(readBuildId({ dist: join(dist, 'none'), env: {} }), 'dev')
  assert.equal(readBuildId({ dist: join(dist, 'none'), env: { BUILD_ID: 'abc' } }), 'abc')
  writeFileSync(join(dist, 'index.html'), '<script src="/assets/index-1.js">')
  const one = readBuildId({ dist, env: { BUILD_ID: 'abc' } })
  assert.match(one, /^[0-9a-f]{12}$/)
  writeFileSync(join(dist, 'index.html'), '<script src="/assets/index-2.js">')
  assert.notEqual(readBuildId({ dist, env: {} }), one)
  mkdirSync(join(dist, '.vite'))
  writeFileSync(join(dist, '.vite/manifest.json'), '{"a":1}')
  assert.match(readBuildId({ dist, env: {} }), /^[0-9a-f]{12}$/)
})

test('every API reply carries x-build, and the day sync reports the same id', async () => {
  const { handle } = await import('../lib/http/app.js')
  const { buildId } = await import('../lib/build-id.js')
  const res = await handle(new Request('https://x.test/api/nothing-here'))
  assert.equal(res.headers.get('x-build'), buildId())
  const page = await handle(new Request('https://x.test/'))
  assert.equal(page.headers.get('x-build'), null, 'only /api/* replies carry it')
})
