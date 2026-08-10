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

let sql = null
let override = null

export function db() {
  if (override) return override
  if (sql) return sql
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.')
  sql = neon(url)
  return sql
}

export const _resetForTests = () => { sql = null; override = null }

// An explicit seam for tests. ESM exports cannot be redefined from outside, so
// the alternative is either a live database in unit tests — which means they get
// skipped on a laptop at 2 AM, exactly when you want them — or a mocking library
// to work around a language rule. One assignable variable is cheaper than both.
export function _setDbForTests(fn) { override = fn }
