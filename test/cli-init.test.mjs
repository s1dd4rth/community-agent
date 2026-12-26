// `community-agent init` and `event add`, driven through main() with a scripted
// io and a temp directory as the project. Nothing here touches the repository's
// own config or .env.
import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { main } from '../lib/cli/index.js'
import { validate } from '../lib/config.js'
import { resolveModules } from '../lib/features.js'
import { openFilePglite } from '../lib/db-pglite.js'
import { writeConfig } from '../lib/cli/write-config.js'

let dir
const savedDb = process.env.DATABASE_URL
const savedJson = process.env.COMMUNITY_CONFIG_JSON

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'community-cli-'))
  delete process.env.DATABASE_URL
  delete process.env.COMMUNITY_CONFIG_JSON
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  if (savedDb === undefined) delete process.env.DATABASE_URL
  else process.env.DATABASE_URL = savedDb
  if (savedJson !== undefined) process.env.COMMUNITY_CONFIG_JSON = savedJson
})

// A scripted terminal. `answers` are consumed in order; asking when none are
// left fails the test, which is how --yes proves it never asks.
function scripted(answers = [], extra = {}) {
  const asked = []
  const out = []
  const err = []
  const io = {
    cwd: dir,
    asked,
    lines: out,
    errors: err,
    async ask(question, opts = {}) {
      asked.push({ question, ...opts })
      if (!answers.length) throw new Error(`unexpected question: ${question}`)
      return answers.shift()
    },
    async confirm(question, def) {
      asked.push({ question })
      if (!answers.length) throw new Error(`unexpected confirm: ${question}`)
      const a = answers.shift()
      return a === '' ? def : /^y/i.test(a)
    },
    out: (line) => out.push(String(line)),
    err: (line) => err.push(String(line)),
    ...extra,
  }
  return io
}

let loads = 0
async function readConfig() {
  const url = `${pathToFileURL(join(dir, 'community.config.js')).href}?t=${Date.now()}-${loads++}`
  return (await import(url)).default
}

function readEnv() {
  const env = {}
  for (const line of readFileSync(join(dir, '.env'), 'utf8').split('\n')) {
    const eq = line.indexOf('=')
    if (eq > 0 && !line.startsWith('#')) env[line.slice(0, eq)] = line.slice(eq + 1)
  }
  return env
}

test('init --yes --type conference writes a config that validates and an .env with secrets', async () => {
  const io = scripted()
  const code = await main(['init', '--yes', '--type', 'conference', '--community', 'Riverside Makers'], io)
  assert.equal(code, 0, io.errors.join('\n'))
  assert.equal(io.asked.length, 0)

  const config = await readConfig()
  assert.doesNotThrow(() => validate(config))
  assert.equal(config.site.name, 'Riverside Makers')
  assert.equal(config.events.length, 1)
  assert.equal(config.events[0].type, 'conference')
  assert.ok(readFileSync(join(dir, 'community.config.js'), 'utf8').startsWith('export default {\n  '))

  const env = readEnv()
  assert.equal(env.DATABASE_URL, 'pglite:./.data/community')
  assert.equal(env.MAIL_PROVIDER, undefined, 'the config says console; .env must not outrank it')
  for (const key of ['ADMIN_TOKEN', 'BADGE_SECRET', 'UNSUBSCRIBE_SECRET']) {
    assert.match(env[key], /^[A-Za-z0-9_-]{32}$/, key)
  }
  assert.notEqual(env.ADMIN_TOKEN, env.BADGE_SECRET)

  // Secrets never reach the terminal; the next steps do.
  const printed = io.lines.join('\n')
  for (const key of ['ADMIN_TOKEN', 'BADGE_SECRET', 'UNSUBSCRIBE_SECRET']) {
    assert.ok(!printed.includes(env[key]), `${key} was printed`)
  }
  assert.match(printed, /npm run dev/)
  assert.match(printed, new RegExp(`/events/${config.events[0].slug}`))
  assert.match(printed, /npm run demo/)

  // The tables the conference needs exist.
  const pg = await openFilePglite(join(dir, '.data', 'community'))
  try {
    const rows = (await pg.query(`select table_name from information_schema.tables where table_name in ('registrations', 'checkins', 'teams')`)).rows
    assert.deepEqual(rows.map((r) => r.table_name).sort(), ['checkins', 'registrations'])
  } finally { await pg.close() }
})

test('init offers the conference features pre-ticked, and a meetup none of them', async () => {
  const six = ['agenda', 'talkCheckin', 'ratings', 'missedScans', 'speakers', 'crew']
  assert.equal(await main(['init', '--yes', '--type', 'conference', '--slug', 'conf-27'], scripted()), 0)
  let config = await readConfig()
  assert.doesNotThrow(() => validate(config))
  let event = config.events.find((e) => e.slug === 'conf-27')
  let modules = resolveModules(event.type, event.modules)
  for (const id of six) assert.equal(modules[id], true, id)

  rmSync(join(dir, 'community.config.js'))
  assert.equal(await main(['init', '--yes', '--type', 'meetup', '--slug', 'meet-27'], scripted()), 0)
  config = await readConfig()
  event = config.events.find((e) => e.slug === 'meet-27')
  modules = resolveModules(event.type, event.modules)
  for (const id of six) assert.equal(modules[id], false, id)
})

test('the first question is what you are running', async () => {
  const io = scripted([])
  await main(['init'], io).catch(() => {})
  assert.equal(io.asked[0].question, 'What are you running?')
  assert.deepEqual(io.asked[0].choices, ['Conference', 'Hackathon', 'Meetup series'])
})

test('features default from the preset and --features adjusts them', async () => {
  const io = scripted()
  const code = await main(['init', '--yes', '--type', 'hackathon', '--slug', 'hack-27', '--features', '-feedback,import'], io)
  assert.equal(code, 0, io.errors.join('\n'))
  const config = await readConfig()
  const event = config.events.find((e) => e.slug === 'hack-27')
  const modules = resolveModules(event.type, event.modules)
  assert.equal(modules.feedback, false)
  assert.equal(modules.import, true)
  assert.equal(modules.judging, true)                  // still the preset
  // Judging is on, so placeholder tracks and a rubric make it validate, and the
  // next steps say to edit them.
  assert.doesNotThrow(() => validate(config))
  assert.ok(event.tracks.length > 0)
  assert.match(io.lines.join('\n'), /tracks and rubric/i)

  const other = scripted()
  assert.equal(await main(['init', '--yes', '--type', 'conference', '--slug', 'c', '--features', 'judging'], other), 1)
  assert.match(other.errors.join('\n'), /judging needs teams/)
})

test('re-running init keeps hand edits and data', async () => {
  assert.equal(await main(['init', '--yes', '--type', 'conference', '--slug', 'conf-27'], scripted()), 0)

  const file = join(dir, 'community.config.js')
  const edited = readFileSync(file, 'utf8').replace('"site": {', '"site": {\n    "tagline": "Hand written.",')
  writeFileSync(file, edited)

  const dbPath = join(dir, '.data', 'community')
  let pg = await openFilePglite(dbPath)
  await pg.query(`insert into registrations (email, name, event_slug) values ('asha@example.org', 'Asha Rao', 'conf-27')`)
  await pg.close()
  const envBefore = readFileSync(join(dir, '.env'), 'utf8')

  const io = scripted()
  assert.equal(await main(['init', '--yes', '--type', 'meetup', '--slug', 'meetup-may'], io), 0, io.errors.join('\n'))

  const config = await readConfig()
  assert.equal(config.site.tagline, 'Hand written.')
  assert.deepEqual(config.events.map((e) => e.slug), ['conf-27', 'meetup-may'])
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), envBefore)

  pg = await openFilePglite(dbPath)
  try {
    const rows = (await pg.query('select email from registrations')).rows
    assert.deepEqual(rows, [{ email: 'asha@example.org' }])
  } finally { await pg.close() }
})

test('.env keys that exist are never overwritten', async () => {
  writeFileSync(join(dir, '.env'), '# mine\nADMIN_TOKEN=keep-this-one\nMAIL_PROVIDER=smtp\nBADGE_SECRET=\n')
  assert.equal(await main(['init', '--yes', '--type', 'meetup'], scripted()), 0)
  const env = readEnv()
  assert.equal(env.ADMIN_TOKEN, 'keep-this-one')
  assert.equal(env.MAIL_PROVIDER, 'smtp')
  assert.match(env.BADGE_SECRET, /^[A-Za-z0-9_-]{32}$/)   // empty counts as missing
  assert.match(env.UNSUBSCRIBE_SECRET, /^[A-Za-z0-9_-]{32}$/)
  assert.ok(readFileSync(join(dir, '.env'), 'utf8').startsWith('# mine\n'))
})

test('event add refuses a slug that exists', async () => {
  assert.equal(await main(['init', '--yes', '--type', 'meetup', '--slug', 'meetup-may'], scripted()), 0)
  const before = readFileSync(join(dir, 'community.config.js'), 'utf8')
  const io = scripted()
  assert.equal(await main(['event', 'add', '--yes', '--type', 'meetup', '--slug', 'meetup-may'], io), 1)
  assert.match(io.errors.join('\n'), /meetup-may/)
  assert.equal(readFileSync(join(dir, 'community.config.js'), 'utf8'), before)

  const ok = scripted()
  assert.equal(await main(['event', 'add', '--yes', '--type', 'hackathon', '--slug', 'hack-june', '--start', '2027-06-05', '--end', '2027-06-06'], ok), 0, ok.errors.join('\n'))
  const config = await readConfig()
  assert.deepEqual(config.events.map((e) => e.slug), ['meetup-may', 'hack-june'])
  assert.doesNotThrow(() => validate(config))
})

test('a bad --database-url is not written', async () => {
  const url = 'postgres://someone:hunter2@ep-example.neon.tech/db'
  // A driver error that quotes the URL and the password, which real ones do.
  const io = scripted([], { connect: async () => {
    throw new Error(`password authentication failed for ${url} (password "hunter2")`)
  } })
  assert.equal(await main(['init', '--yes', '--type', 'meetup', '--where', 'neon', '--database-url', url], io), 1)
  const said = [...io.errors, ...io.lines].join('\n')
  assert.match(said, /password authentication failed/)
  assert.match(said, /neon\.tech/i)                     // the sign-up steps
  assert.ok(!said.includes('hunter2'), said)
  assert.ok(!said.includes(url), said)
  assert.ok(!existsSync(join(dir, '.env')))
  assert.ok(!existsSync(join(dir, 'community.config.js')))
})

test('a tables-step error never prints the database password', async () => {
  const url = 'postgres://someone:hunter2@ep-example.neon.tech/db'
  writeFileSync(join(dir, '.env'), `DATABASE_URL=${url}\n`)
  const ensureTables = async () => {
    throw new Error(`could not reach ${url}: password "hunter2" rejected`)
  }
  const io = scripted([], { ensureTables })
  assert.equal(await main(['init', '--yes', '--type', 'meetup', '--slug', 'meetup-may'], io), 1)
  let said = [...io.errors, ...io.lines].join('\n')
  assert.match(said, /tables were not created: could not reach <DATABASE_URL>: password "<password>" rejected/)
  assert.ok(!said.includes('hunter2'), said)
  assert.ok(!said.includes(url), said)

  const add = scripted([], { ensureTables })
  assert.equal(await main(['event', 'add', '--yes', '--type', 'meetup', '--slug', 'meetup-june'], add), 1)
  said = [...add.errors, ...add.lines].join('\n')
  assert.match(said, /tables were not created: could not reach <DATABASE_URL>/)
  assert.ok(!said.includes('hunter2'), said)
  assert.ok(!said.includes(url), said)
})

test('the .env.example placeholder DATABASE_URL counts as unset', async () => {
  const placeholder = 'postgres://user:pass@host/db'
  writeFileSync(join(dir, '.env'), `# copied from .env.example\nBADGE_SECRET=\nDATABASE_URL=${placeholder}\nMAIL_PROVIDER=console\n`)
  // As the real command sees it: loadEnv has already put the placeholder in
  // the environment.
  process.env.DATABASE_URL = placeholder
  const io = scripted()
  assert.equal(await main(['init', '--yes', '--type', 'meetup', '--where', 'local'], io), 0, io.errors.join('\n'))
  const text = readFileSync(join(dir, '.env'), 'utf8')
  assert.equal(readEnv().DATABASE_URL, 'pglite:./.data/community')
  assert.equal(text.match(/^DATABASE_URL=/gm).length, 1)   // replaced in place, not appended
  assert.ok(text.indexOf('DATABASE_URL=') < text.indexOf('MAIL_PROVIDER='))
  assert.ok(existsSync(join(dir, '.data', 'community')))

  // Interactively, the same placeholder means the where question is asked,
  // and Neon asks for a real URL.
  rmSync(join(dir, 'community.config.js'))
  writeFileSync(join(dir, '.env'), `DATABASE_URL=${placeholder}\n`)
  const real = 'postgres://me:secret@ep-real.neon.tech/db'
  const ask = scripted(['Conference', 'Riverside', 'Conf', '', '2027-04-17', '', 'Asia/Kolkata', '', '',
    'Neon (hosted Postgres)', real], { connect: async () => {}, ensureTables: async () => [] })
  assert.equal(await main(['init'], ask), 0, ask.errors.join('\n'))
  assert.ok(ask.asked.some((q) => q.question === 'Where should the data live?'))
  assert.equal(readEnv().DATABASE_URL, real)
})

test('an unknown command prints usage and returns 2', async () => {
  const io = scripted()
  assert.equal(await main(['frobnicate'], io), 2)
  assert.match(io.errors.join('\n'), /Usage: community-agent/)
})

// C1. init used to write MAIL_PROVIDER=console into .env, and the environment
// outranks mail.provider — so after switching the config to a real provider, a
// real send printed to the terminal, said "Sent 1 of 1", and wrote a ledger row
// that blocked the real send for good.
test('C1: after init, switching mail.provider to resend sends with resend, not console', async () => {
  const io = scripted()
  assert.equal(await main(['init', '--yes', '--type', 'conference', '--community', 'Riverside Makers', '--slug', 'summit'], io), 0, io.errors.join('\n'))

  // As bin/community-agent.mjs does: .env into the environment, never over it.
  const env = readEnv()
  const keys = [...new Set([...Object.keys(env), 'RESEND_API_KEY', 'MAIL_PROVIDER', 'COMMUNITY_CONFIG'])]
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  delete process.env.COMMUNITY_CONFIG   // the project's own config file, as on a laptop
  for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v
  process.env.RESEND_API_KEY = 're_test'
  const realFetch = globalThis.fetch
  const handed = []
  globalThis.fetch = async (url, init) => {
    const body = [].concat(JSON.parse(init.body))
    handed.push(...body.flatMap((m) => m.to))
    const json = { data: body.map((_, i) => ({ id: `em_${i}` })) }
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  const realLog = console.log
  const printed = []
  console.log = (...a) => printed.push(a.join(' '))
  try {
    const config = await readConfig()
    config.site.url = 'https://riverside.example.net'
    config.mail = { from: 'Riverside Makers <hello@riverside.example.net>', provider: 'resend' }
    writeConfig(config, join(dir, 'community.config.js'))
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'templates'))
    writeFileSync(join(dir, 'templates', 'hello.txt'), 'subject: Hello\n\nHi {{first_name}}. Leave: {{unsubscribe_url}}\n')

    const pg = await openFilePglite(join(dir, '.data', 'community'))
    try {
      await pg.query("insert into registrations (email, name, event_slug) values ('asha@example.org', 'Asha', 'summit')")
    } finally { await pg.close() }

    const argv = ['send', '--event', 'summit', '--template', 'hello', '--to', 'registered']
    const dry = scripted()
    assert.equal(await main(argv, dry), 0, dry.errors.join('\n'))
    assert.match(dry.lines.join('\n'), /^1 will get "Hello" via resend \(/m)

    const go = scripted()
    assert.equal(await main([...argv, '--send', '--confirm', '1'], go), 0, go.errors.join('\n'))
    assert.ok(go.lines.includes('Sent 1 of 1 via resend. Failed 0.'), go.lines.join('\n'))
    assert.deepEqual(handed, ['asha@example.org'], 'the provider was handed the message')
    assert.ok(!printed.some((l) => /\nTO {6}asha@example\.org/.test(l)), 'and the console did not print it')
  } finally {
    console.log = realLog
    globalThis.fetch = realFetch
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})
