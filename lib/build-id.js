// Which build of the web app this server is serving.
//
// A phone that opened the day app at 08:00 may still be running that JavaScript
// at 15:00, after a fix was deployed in between. Every API reply carries
// `x-build`; the app compares it with the build its own page came from and
// reloads once when they differ (src/lib/buildCheck.js).
//
// The id is a hash of dist/index.html, which names the content-hashed entry
// files, so it changes exactly when the built client does. Without a build
// (the API alone, tests) it falls back to BUILD_ID, then to 'dev', and 'dev'
// never triggers a reload.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const DIST = join(fileURLToPath(new URL('..', import.meta.url)), 'dist')

/** Pure: the id for a given dist directory and environment. */
export function readBuildId({ dist = DIST, env = process.env } = {}) {
  for (const file of ['.vite/manifest.json', 'index.html']) {
    const p = join(dist, file)
    if (existsSync(p)) return createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 12)
  }
  return String(env.BUILD_ID || '').trim() || 'dev'
}

let cached
/** Read once at startup: a build does not change under a running server. */
export const buildId = () => (cached ??= readBuildId())
