import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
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
