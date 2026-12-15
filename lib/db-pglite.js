// The PGlite side of the database handle: the tagged-template adapter, and the
// file-backed open used by DATABASE_URL=pglite:<path>.
//
// PGlite is an optionalDependency, imported only when something asks for it.
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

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

/** Open a file-backed PGlite. The path is relative to the current directory. */
export async function openFilePglite(path) {
  if (!path) throw new Error('DATABASE_URL=pglite: needs a path, for example pglite:./.data/community')
  const dir = resolve(path)
  mkdirSync(dirname(dir), { recursive: true })
  const PGlite = await loadPGlite()
  const pg = new PGlite(dir)
  await pg.waitReady
  return pg
}
