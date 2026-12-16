// Reading and writing the two files `init` owns: community.config.js and .env.
//
// BOTH ARE THE ORGANISER'S FILES FIRST. `init` runs again — for a second event,
// or because somebody is not sure it worked — and a re-run that resets a
// tagline someone wrote by hand, or rotates the badge secret printed badges are
// signed with, would be the tool quietly undoing their work. So the config is
// read, merged and written back with everything it did not ask about intact,
// and .env only ever gains keys.
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { randomBytes } from 'node:crypto'

const PREFIX = 'export default '

/** The config as `export default ` + JSON, two-space indented, ending in a newline. */
export function writeConfig(config, path) {
  writeFileSync(path, `${PREFIX}${JSON.stringify(config, null, 2)}\n`)
}

let loads = 0

/**
 * The config at `path`, loaded the way the server loads it (as a module), or
 * null when there is no file.
 *
 * `plain` says whether the file is exactly what writeConfig writes. A file
 * somebody has commented, or written as JavaScript, loses that when it is
 * written back as JSON — the caller keeps a copy first.
 */
export async function readConfigFile(path) {
  if (!existsSync(path)) return null
  const text = readFileSync(path, 'utf8')
  // A query string makes each read a fresh module: import() caches by URL, and
  // a second read in one process would otherwise return the first file.
  const mod = await import(`${pathToFileURL(path).href}?read=${Date.now()}-${loads++}`)
  const config = mod.default
  if (!config || typeof config !== 'object') {
    throw new Error(`${path} must have a configuration object as its default export.`)
  }
  let plain = false
  if (text.startsWith(PREFIX)) {
    try { JSON.parse(text.slice(PREFIX.length)); plain = true } catch { plain = false }
  }
  return { config, plain }
}

/** Keep a copy of a hand-written config before it is rewritten as JSON. */
export function backupConfig(path) {
  const backup = `${path}.bak`
  copyFileSync(path, backup)
  return backup
}

/** KEY=value pairs in a .env file; {} when there is none. Quotes are stripped. */
export function readEnvFile(path) {
  if (!existsSync(path)) return {}
  const env = {}
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    env[line.slice(0, eq).trim()] = value
  }
  return env
}

// Values .env.example ships that look like settings and are not. A copied
// example must read as "not set yet", or init would keep a URL that points at
// nothing and never ask where the data should live.
export const PLACEHOLDERS = { DATABASE_URL: 'postgres://user:pass@host/db' }

/** A value is set when it is non-empty and not the example's placeholder. */
export const isSet = (key, value) => Boolean(value) && value !== PLACEHOLDERS[key]

export const newSecret = () => randomBytes(24).toString('base64url')

/**
 * Add the keys in `wanted` that .env does not have, and return their names.
 *
 * A key that is present with a value is never touched. A key that is present
 * but EMPTY (`BADGE_SECRET=`, the shape .env.example ships in), or holding
 * the example's placeholder, counts as missing and is filled where it stands, so the file keeps its order and its
 * comments.
 */
export function addEnvKeys(path, wanted) {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const have = readEnvFile(path)
  const added = []
  const lines = text ? text.replace(/\n$/, '').split('\n') : []
  for (const [key, value] of Object.entries(wanted)) {
    if (isSet(key, have[key])) continue
    const at = lines.findIndex((l) => l.trim().startsWith(`${key}=`))
    if (at >= 0) lines[at] = `${key}=${value}`
    else lines.push(`${key}=${value}`)
    added.push(key)
  }
  if (added.length) writeFileSync(path, `${lines.join('\n')}\n`)
  return added
}
