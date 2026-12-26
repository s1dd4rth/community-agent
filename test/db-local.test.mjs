import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { db, openDb, closeDb, _resetForTests } from '../lib/db.js'

const saved = process.env.DATABASE_URL
afterEach(async () => {
  await closeDb()
  _resetForTests()
  if (saved === undefined) delete process.env.DATABASE_URL
  else process.env.DATABASE_URL = saved
})

test('data written through a pglite: url survives reopening', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'community-db-'))
  try {
    process.env.DATABASE_URL = `pglite:${join(dir, 'nested', 'community')}`

    await openDb()
    await db()`create table registrations (email text, name text)`
    await db()`insert into registrations (email, name) values (${'asha@example.org'}, ${'Asha Rao'})`
    await closeDb()

    await openDb()
    const rows = await db()`select email, name from registrations`
    assert.deepEqual(rows, [{ email: 'asha@example.org', name: 'Asha Rao' }])
  } finally {
    await closeDb()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unknown url scheme names the two that work', async () => {
  process.env.DATABASE_URL = 'mysql://u:p@host/db'
  assert.throws(() => db(), /postgres:\/\/.*pglite:/s)
  await assert.rejects(openDb(), /postgres:\/\/.*pglite:/s)
})

test('db() on a pglite: url before openDb() says to call openDb', () => {
  process.env.DATABASE_URL = 'pglite:./.data/never-opened'
  assert.throws(() => db(), /openDb/)
})

// I1. Two processes on one PGlite folder each keep their own copy, and the last
// to close wins: the other's writes are lost without an error from either.
test('I1: a second opener of a pglite folder is refused while the first holds it', async () => {
  const { openFilePglite } = await import('../lib/db-pglite.js')
  const dir = mkdtempSync(join(tmpdir(), 'community-lock-'))
  const path = join(dir, 'community')
  try {
    const first = await openFilePglite(path)
    try {
      await assert.rejects(openFilePglite(path),
        new RegExp(`^Error: Another process \\(pid ${process.pid}\\) has ${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} open — stop the server first, or point DATABASE_URL at Postgres\\.$`))
    } finally { await first.close() }
    assert.ok(!existsSync(`${path}.lock`), 'closing released the lock')

    // A lock written by another live owner — this pid, a different token.
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: process.pid, token: 'somebody-else' }))
    await assert.rejects(openFilePglite(path), /Another process \(pid \d+\) has .* open/)
    // Refusing does not take the other owner's lock away.
    assert.equal(JSON.parse(readFileSync(`${path}.lock`, 'utf8')).token, 'somebody-else')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('I1: a stale lock (its pid no longer running) is taken over', async () => {
  const { openFilePglite } = await import('../lib/db-pglite.js')
  const dir = mkdtempSync(join(tmpdir(), 'community-lock-'))
  const path = join(dir, 'community')
  try {
    const dead = spawnSync(process.execPath, ['-e', '']).pid
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: dead, token: 'crashed' }))
    const pg = await openFilePglite(path)
    try {
      assert.equal(JSON.parse(readFileSync(`${path}.lock`, 'utf8')).pid, process.pid)
    } finally { await pg.close() }
    assert.ok(!existsSync(`${path}.lock`))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('I1: closeDb releases the lock, so the next command can open the folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'community-lock-'))
  const path = join(dir, 'community')
  try {
    process.env.DATABASE_URL = `pglite:${path}`
    await openDb()
    assert.ok(existsSync(`${path}.lock`))
    await closeDb()
    assert.ok(!existsSync(`${path}.lock`))
    await openDb()
    await closeDb()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('I1: the lock is released when the holder is stopped with SIGTERM or SIGINT', async () => {
  const { spawn } = await import('node:child_process')
  const mod = new URL('../lib/db-pglite.js', import.meta.url).href
  const dir = mkdtempSync(join(tmpdir(), 'community-lock-'))
  try {
    for (const sig of ['SIGTERM', 'SIGINT']) {
      const path = join(dir, `community-${sig}`)
      const child = spawn(process.execPath, ['--input-type=module', '-e',
        `const { lockPglite } = await import(${JSON.stringify(mod)}); lockPglite(${JSON.stringify(path)}); console.log('locked'); setInterval(() => {}, 1000)`])
      await new Promise((ok, fail) => { child.stdout.once('data', ok); child.once('exit', () => fail(new Error('child exited early'))) })
      assert.equal(JSON.parse(readFileSync(`${path}.lock`, 'utf8')).pid, child.pid)
      const exited = new Promise((ok) => child.once('exit', (code, signal) => ok(signal)))
      child.kill(sig)
      assert.equal(await exited, sig, 'the signal still ends the process')
      assert.ok(!existsSync(`${path}.lock`), `${sig} released the lock`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
