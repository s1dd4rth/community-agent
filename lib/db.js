// Database handle.
//
// Neon over HTTP, because the platform targets serverless deployment where a
// connection pool is a liability. Swappable: everything above this uses tagged
// template queries, which node-postgres also supports.
//
// Schema creation lives in ensure*Model() functions called from setup paths and
// NEVER from a request handler. Its predecessor learned this the hard way: an
// `alter table … if not exists` measured at ~6.3 seconds against Neon in
// production, and it was sitting on the badge-scanning path with a queue of
// four hundred people waiting.
import { neon } from '@neondatabase/serverless'
import { adapter, openFilePglite } from './db-pglite.js'

const BAD_URL = 'DATABASE_URL must start with postgres:// (or postgresql://) for a hosted database, '
  + 'or pglite:<path> to keep data on this laptop, for example pglite:./.data/community.'

let sql = null
let pg = null
let override = null

const isPglite = (url) => url.startsWith('pglite:')
const isPostgres = (url) => /^postgres(ql)?:\/\//.test(url)

function urlOrThrow() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.')
  if (!isPglite(url) && !isPostgres(url)) throw new Error(BAD_URL)
  return url
}

export function db() {
  if (override) return override
  if (sql) return sql
  const url = urlOrThrow()
  if (isPglite(url)) {
    throw new Error('DATABASE_URL is a pglite: path, which has to be opened first: call `await openDb()` once at start-up.')
  }
  sql = neon(url)
  return sql
}

/**
 * Open the database once at server or CLI start. A no-op for Neon (db() is
 * synchronous there); for pglite:<path> it opens the file-backed database, after
 * which db() returns it.
 */
export async function openDb() {
  if (override || sql) return
  const url = urlOrThrow()
  if (!isPglite(url)) return
  pg = await openFilePglite(url.slice('pglite:'.length))
  sql = adapter(pg)
}

/** Close a file-backed database so the process can exit and the next open sees the data. */
export async function closeDb() {
  const open = pg
  pg = null
  if (open) { sql = null; await open.close() }
}

export const _resetForTests = () => { sql = null; pg = null; override = null }

// An explicit seam for tests. ESM exports cannot be redefined from outside, so
// the alternative is either a live database in unit tests — which means they get
// skipped on a laptop at 2 AM, exactly when you want them — or a mocking library
// to work around a language rule. One assignable variable is cheaper than both.
export function _setDbForTests(fn) { override = fn }
