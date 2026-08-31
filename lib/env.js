// Load .env, if there is one.
//
// The quick start says "copy .env.example to .env" and then run something. That
// instruction was false for as long as this file did not exist: nothing read
// the file, so DATABASE_URL stayed unset and the first command a new user ran
// failed with an error telling them to do the thing they had just done.
//
// Written by hand rather than taking dotenv, because a platform whose whole
// pitch is one dependency should not acquire a second one for fifteen lines.
// Node's own --env-file would also do it, but it throws when the file is absent
// on Node 20, and "no .env" is a perfectly ordinary way to run this — on a
// host, every value comes from the environment already.
//
// THE ENVIRONMENT ALWAYS WINS. A value already set is never overwritten, so a
// stale .env on a laptop cannot quietly override what a deploy passed in. That
// is the direction that fails safely: a missing variable is loud, a wrong one
// is silent.
import { readFileSync, existsSync } from 'node:fs'

/**
 * Load .env files, nearest-wins, environment always beating both.
 *
 * `.env.local` is read FIRST and is what tooling writes: `vercel env pull` and
 * the marketplace integrations put real credentials there, and it is the file
 * the standard .gitignore already excludes. Reading only `.env` meant a
 * database that was correctly provisioned and correctly connected still looked
 * unset to every command in this repo.
 *
 * Order matters and is the same rule as everywhere else here: whatever is set
 * first stays. The environment wins over .env.local, which wins over .env, so a
 * stale file on a laptop can never quietly override what a deploy passed in.
 */
export function loadEnv(file = '.env') {
  const first = file === '.env' ? loadOne('.env.local') : { loaded: false, count: 0 }
  const second = loadOne(file)
  return { loaded: first.loaded || second.loaded, count: first.count + second.count }
}

function loadOne(file) {
  if (!existsSync(file)) return { loaded: false, count: 0 }
  let count = 0
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    // Quoted values may legitimately contain spaces or a '#'.
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (process.env[key] === undefined) { process.env[key] = value; count += 1 }
  }
  return { loaded: true, count }
}
