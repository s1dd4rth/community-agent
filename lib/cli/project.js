// What `init` and `event add` share: the questions about one event, the
// database step afterwards, and the next steps printed at the end.
import { join, resolve, isAbsolute } from 'node:path'
import { parseArgs } from 'node:util'
import { TYPES, FEATURES, presetModules, resolveModules } from '../features.js'
import { openDb, closeDb } from '../db.js'
import { ensureForConfig } from '../schema.js'
import { readEnvFile, isSet } from './write-config.js'

/** A failure the command reports in one line and exits with `code`. */
export class CliError extends Error {
  constructor(message, code = 1) { super(message); this.code = code }
}

export const CONFIG_FILE = 'community.config.js'
export const LOCAL_DATABASE_URL = 'pglite:./.data/community'

const TYPE_CHOICES = { Conference: 'conference', Hackathon: 'hackathon', 'Meetup series': 'meetup' }
const TYPE_LABEL = { conference: 'Conference', hackathon: 'Hackathon', meetup: 'Meetup' }

// Commands that reach the database run inside this, so DATABASE_URL=pglite:<path>
// is opened before db() is called and closed again so the process can exit.
export async function withDb(fn) {
  await openDb()
  try { return await fn() } finally { await closeDb() }
}

export const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'event'

const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
const systemTimezone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' }
}

/**
 * The answer to one question: the flag if it was given, the default under
 * --yes, and otherwise whatever the person types.
 */
export function asker(io, flags) {
  return async (flag, question, opts = {}) => {
    if (flags[flag] !== undefined) return String(flags[flag]).trim()
    if (flags.yes) return opts.default ?? ''
    return String(await io.ask(question, opts)).trim() || opts.default || ''
  }
}

export async function askType(io, flags) {
  if (flags.type !== undefined) {
    const t = String(flags.type).toLowerCase()
    if (!TYPES.includes(t)) throw new CliError(`--type must be one of ${TYPES.join(', ')}, not "${flags.type}".`, 2)
    return t
  }
  if (flags.yes) return 'conference'
  const label = await io.ask('What are you running?', { choices: Object.keys(TYPE_CHOICES), default: 'Conference' })
  return TYPE_CHOICES[label] || 'conference'
}

/**
 * `a,b,-c` on top of a type's preset: a bare or `+` name switches a feature
 * on, `-` switches it off. Returns only what differs from the preset, which is
 * what the config stores — the preset already says the rest.
 */
export function applyFeatures(type, spec) {
  const preset = presetModules(type)
  const modules = { ...preset }
  for (const raw of String(spec || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const off = raw.startsWith('-')
    const id = raw.replace(/^[-+]/, '')
    if (!(id in preset)) {
      throw new CliError(`"${id}" is not a feature. Features: ${FEATURES.map((f) => f.id).join(', ')}`)
    }
    modules[id] = !off
  }
  const diff = Object.fromEntries(Object.entries(modules).filter(([id, on]) => on !== preset[id]))
  try {
    resolveModules(type, diff)
  } catch (e) {
    throw new CliError(e.message)
  }
  return diff
}

async function askFeatures(io, flags, type) {
  if (flags.features !== undefined || flags.yes) return applyFeatures(type, flags.features)
  const preset = presetModules(type)
  io.out(`Features a ${TYPE_LABEL[type].toLowerCase()} starts with:`)
  for (const f of FEATURES) io.out(`  [${preset[f.id] ? 'x' : ' '}] ${f.id.padEnd(13)} ${f.label}`)
  for (;;) {
    const spec = await io.ask('Change any? Like "-feedback,import" (Enter keeps these)', { default: '' })
    try {
      return applyFeatures(type, spec)
    } catch (e) {
      if (!(e instanceof CliError)) throw e
      io.err(e.message)
    }
  }
}

// Judging needs tracks and a rubric to validate. These are shaped like the
// example's and deliberately plain, and the next steps say to edit them.
const PLACEHOLDER_TRACKS = [
  { id: 'open', label: 'Open track' },
  { id: 'community', label: 'Built for this community' },
]
const PLACEHOLDER_RUBRIC = {
  round: 'expo',
  dimensions: [
    { id: 'impact', label: 'Problem & real-world impact', weight: 0.4, anchors: {
      1: 'Generic problem, no identifiable user.',
      3: 'Real problem, plausible user, impact asserted but not evidenced.',
      5: 'Sharp problem for a named community, with evidence it matters.' } },
    { id: 'progress', label: 'Working progress demonstrated', weight: 0.35, anchors: {
      1: 'Slides and mockups only; nothing runs.',
      3: 'Core path works end to end on happy inputs.',
      5: 'Substantially working, demoed live on real input, including the hard part.' } },
    { id: 'technical', label: 'Technical execution', weight: 0.25, anchors: {
      1: 'Held together by hope.',
      3: 'Sensible choices; the architecture holds together.',
      5: 'Real judgement on trade-offs, and it shows in the demo.' } },
  ],
}

/**
 * Ask about one event and return it, ready to append to `events`.
 *
 * `config` is the config it will join (for duplicate slugs and the
 * community-wide timezone), or null on a first init. Throws CliError — naming
 * the slug — when the slug is already taken, before anything is written.
 */
export async function askEvent(io, flags, { config, community, type }) {
  const ask = asker(io, flags)
  const taken = new Set((config?.events || []).map((e) => e.slug))
  const refuse = (slug) => new CliError(
    `There is already an event with the slug "${slug}". Pick another with --slug.`)

  const title = await ask('title', 'What is it called?', { default: `${community} ${TYPE_LABEL[type]}` })
  if (flags.slug !== undefined && taken.has(String(flags.slug))) throw refuse(String(flags.slug))
  const slug = await ask('slug', 'Its address on the site, /events/…', { default: slugify(title) })
  if (taken.has(slug)) throw refuse(slug)

  const start = await ask('start', 'First day (YYYY-MM-DD)', { default: inDays(30) })
  const end = await ask('end', 'Last day (YYYY-MM-DD, Enter for a one-day event)', { default: '' })
  const zoneDefault = config?.timezone || systemTimezone()
  const timezone = await ask('timezone', 'Timezone', { default: zoneDefault })
  const venue = await ask('venue', 'Venue (Enter if not decided yet)', { default: '' })
  const modules = await askFeatures(io, flags, type)

  const event = { slug, type, title, start }
  if (end) event.end = end
  // An event carries its own clock only when it differs from the community's.
  if (config?.timezone && timezone !== config.timezone) event.timezone = timezone
  if (venue) event.venue = venue
  if (Object.keys(modules).length) event.modules = modules
  let placeholders = false
  if (resolveModules(type, modules).judging) {
    event.tracks = PLACEHOLDER_TRACKS.map((t) => ({ ...t }))
    event.rubric = structuredClone(PLACEHOLDER_RUBRIC)
    placeholders = true
  }
  return { event, timezone, placeholders }
}

/**
 * The DATABASE_URL this project will run with: the environment first (as the
 * server reads it), then the project's .env. A relative pglite: path is
 * resolved against the project, not wherever this process happens to be.
 */
export function projectDatabaseUrl(cwd) {
  const fromEnv = process.env.DATABASE_URL
  const fromFile = readEnvFile(join(cwd, '.env')).DATABASE_URL
  const url = isSet('DATABASE_URL', fromEnv) ? fromEnv : isSet('DATABASE_URL', fromFile) ? fromFile : ''
  if (!url.startsWith('pglite:')) return url
  const path = url.slice('pglite:'.length)
  return `pglite:${isAbsolute(path) ? path : resolve(cwd, path)}`
}

/**
 * `text` with a database URL, and the password inside it, taken out.
 *
 * Drivers quote the URL they failed to reach, and some quote the password on
 * its own. Neither belongs on a terminal that may be screen-shared or pasted
 * into an issue.
 */
export function scrub(text, ...urls) {
  let out = String(text)
  for (const url of urls.filter(Boolean)) {
    out = out.split(url).join('<DATABASE_URL>')
    let password = ''
    try { password = new URL(url).password } catch { /* not a URL */ }
    if (password) {
      for (const p of new Set([password, safeDecode(password)])) out = out.split(p).join('<password>')
    }
  }
  return out
}
const safeDecode = (s) => { try { return decodeURIComponent(s) } catch { return s } }

/**
 * Create the tables, through `io.ensureTables` when a test stands one in, and
 * report a failure with the URL scrubbed. Returns true on success.
 */
export async function makeTables(io, config, url, failed) {
  try {
    const tables = await (io.ensureTables || ensureTables)(config, url)
    io.out(`Database ready: ${tables.length} tables.`)
    return true
  } catch (e) {
    io.err(scrub(`${failed}: ${e?.message || e}`, url, process.env.DATABASE_URL))
    io.err('Fix that, then run `npm run setup`.')
    return false
  }
}

/** Create the tables the config's events need. Returns their names. */
export async function ensureTables(config, url) {
  const saved = process.env.DATABASE_URL
  process.env.DATABASE_URL = url
  try {
    return await withDb(() => ensureForConfig(config))
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  }
}

// The screens an event's features bring, for the next steps.
const SCREENS = [
  ['checkin', '/checkin', 'check-in at the door'],
  ['scanKinds', '/scan', 'badge scanning'],
  ['judging', '/judge', 'judging'],
  ['feedback', '/feedback', 'feedback'],
  ['print', '/print', 'badges and certificates'],
]

export function nextSteps(io, { event, placeholders, firstRun }) {
  const base = `http://localhost:${process.env.PORT || 3000}`
  const modules = resolveModules(event.type, event.modules)
  const screens = SCREENS.filter(([id]) => modules[id])
    .map(([, path, what]) => [`${base}${path}?event=${event.slug}`, what])
  const steps = [
    ['npm run dev', 'start the site'],
    [`${base}/events/${event.slug}`, `the event page${modules.registration ? ', with its registration form' : ''}`],
  ]
  const demo = ['npm run demo', 'a seeded demo with invented people, to look around']
  const width = Math.max(...[...steps, ...screens, demo].map(([s]) => s.length)) + 3
  const line = ([s, what]) => io.out(`  ${s.padEnd(width)}${what}`)

  io.out('')
  io.out('Next:')
  steps.forEach(line)
  if (screens.length) {
    io.out('  Screens, once `npm run build` has built the web app:')
    screens.forEach(line)
  }
  line(demo)
  io.out('')
  if (firstRun) {
    io.out(`Before anything is sent: set site.url and mail.from in ${CONFIG_FILE}.`)
    io.out('The admin token and signing secrets are in .env. Keep that file private.')
  }
  if (placeholders) {
    io.out(`The tracks and rubric for ${event.slug} are placeholders: edit them in ${CONFIG_FILE}.`)
  }
}

/**
 * The server reads COMMUNITY_CONFIG_JSON, or the file COMMUNITY_CONFIG names,
 * ahead of community.config.js. Say so when either is set, or the event just
 * added would be missing from the site with no hint why.
 */
export function overrideWarning(io) {
  if (process.env.COMMUNITY_CONFIG_JSON?.trim()) {
    io.out(`Note: COMMUNITY_CONFIG_JSON is set, so the server reads that, not ${CONFIG_FILE}.`)
  } else if (process.env.COMMUNITY_CONFIG && resolve(io.cwd, process.env.COMMUNITY_CONFIG) !== resolve(io.cwd, CONFIG_FILE)) {
    io.out(`Note: COMMUNITY_CONFIG is set to ${process.env.COMMUNITY_CONFIG}, so the server reads that, not ${CONFIG_FILE}.`)
  }
}

/**
 * parseArgs, with a string option's value allowed to start with `-`.
 *
 * `--features -feedback,import` is the documented way to switch a feature off,
 * and strict parseArgs refuses it as ambiguous. Joining it to
 * `--features=-feedback,import` first says what was meant.
 */
export function parseFlags(argv, options) {
  const args = []
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : null
    const next = argv[i + 1]
    if (name && options[name]?.type === 'string' && next !== undefined && next.startsWith('-') && !next.startsWith('--')) {
      args.push(`${argv[i]}=${next}`)
      i += 1
    } else {
      args.push(argv[i])
    }
  }
  return parseArgs({ args, options, strict: true }).values
}
