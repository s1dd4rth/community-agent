// The PGlite side of the database handle: the tagged-template adapter, and the
// file-backed open used by DATABASE_URL=pglite:<path>.
//
// PGlite is an optionalDependency, imported only when something asks for it.
import { mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * neon speaks tagged templates; PGlite speaks (text, params).
 *
 * A parameterless statement may be several statements — `query` runs one and
 * `exec` runs a batch — and getting that wrong reports a syntax error rather
 * than "you sent me two statements".
 */
export function adapter(pg) {
  return async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) {
      const rs = await pg.exec(text)
      return rs[rs.length - 1]?.rows ?? []
    }
    return (await pg.query(text, vals)).rows
  }
}

export async function loadPGlite() {
  try {
    return (await import('@electric-sql/pglite')).PGlite
  } catch (e) {
    throw new Error(
      'A pglite: DATABASE_URL needs @electric-sql/pglite, which is not installed. '
      + `Run \`npm install @electric-sql/pglite\`. Original error: ${e.message}`,
    )
  }
}

// ONE PROCESS AT A TIME, ENFORCED.
//
// PGlite is Postgres in this process's memory, saved to a folder. Two processes
// opening the same folder each hold their own copy and each write it back, so
// whichever closes last wins and the other's rows are gone — a registration
// taken by the server while `import --commit` ran on the same folder vanished
// without an error from either. A lock file beside the folder, with the
// holder's pid in it, turns that into a refusal that says what to do.
const held = new Map()          // lock path -> this open's token
let handlersInstalled = false

const lockPathFor = (dir) => `${dir}.lock`

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

function release(path, token) {
  if (held.get(path) !== token) return
  held.delete(path)
  try {
    const holder = JSON.parse(readFileSync(path, 'utf8'))
    if (holder.token === token) unlinkSync(path)
  } catch { /* already gone, or somebody else's now */ }
}

function releaseAll() {
  for (const [path, token] of [...held]) release(path, token)
}

// Released however the process ends: a closed database, a normal exit, or
// Ctrl-C / a stop signal. A kill -9 cannot be caught, which is what the stale
// lock takeover below is for.
function installHandlers() {
  if (handlersInstalled) return
  handlersInstalled = true
  process.on('exit', releaseAll)
  for (const sig of ['SIGINT', 'SIGTERM']) {
    const onSignal = () => {
      releaseAll()
      process.removeListener(sig, onSignal)
      // Nobody else is listening: end the process the way the signal would have.
      if (process.listenerCount(sig) === 0) process.kill(process.pid, sig)
    }
    process.on(sig, onSignal)
  }
}

/**
 * Take the lock for a PGlite folder, or refuse with who holds it.
 * A lock whose pid is no longer running is stale and taken over.
 * @returns {() => void} release
 */
export function lockPglite(dir) {
  const path = lockPathFor(dir)
  const token = randomUUID()
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      writeFileSync(path, JSON.stringify({ pid: process.pid, token }), { flag: 'wx' })
      held.set(path, token)
      installHandlers()
      return () => release(path, token)
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
    let holder = null
    try { holder = JSON.parse(readFileSync(path, 'utf8')) } catch { /* unreadable: treat as stale */ }
    const pid = Number(holder?.pid)
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
      throw new Error(`Another process (pid ${pid}) has ${dir} open — stop the server first, or point DATABASE_URL at Postgres.`)
    }
    try { unlinkSync(path) } catch { /* another opener took it over first */ }
  }
  throw new Error(`Could not take the lock on ${dir} (${path}). Is another process opening it right now?`)
}

/** Open a file-backed PGlite. The path is relative to the current directory. */
export async function openFilePglite(path) {
  if (!path) throw new Error('DATABASE_URL=pglite: needs a path, for example pglite:./.data/community')
  const dir = resolve(path)
  mkdirSync(dirname(dir), { recursive: true })
  const PGlite = await loadPGlite()
  const unlock = lockPglite(dir)
  let pg
  try {
    pg = new PGlite(dir)
    await pg.waitReady
  } catch (e) {
    unlock()
    throw e
  }
  // Closing the database is what hands the folder to the next process.
  const close = pg.close.bind(pg)
  pg.close = async () => {
    try { await close() } finally { unlock() }
  }
  return pg
}
