// `community-agent posters --event <slug> [--out <dir>]`: one SVG per hall per action, to print and
// stick on the door. Each has the hall's name, IN or OUT in large type, and the QR of the signed hall
// code as a `/day?h=` link, so a phone's own camera opens the day app and a pass already saved there
// checks in. Halls come from the database (so halls imported from a CSV or Sessionize are included);
// with no database to read, from the event's config agenda. Writes files only.
import { resolve, join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import QRCode from 'qrcode'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { hallCode } from '../talks.js'
import { listAgenda } from '../agenda.js'
import { CliError, CONFIG_FILE, parseFlags, withDb, projectDatabaseUrl, scrub } from './project.js'

export const USAGE = 'community-agent posters --event <slug> [--out <dir>]'
const fileSafe = (key) => String(key).replace(/[^\w-]+/g, '_').slice(0, 60) || 'hall'

// The event's halls from the database. `halls` is null when there is no database configured (use the
// config's), and `warning` says so when the agenda tables are not set up yet. Any other failure (a wrong
// or unreachable DATABASE_URL, say) is an error: falling back would quietly leave imported halls unprinted.
async function hallsFromDb(slug, cwd) {
  const url = projectDatabaseUrl(cwd)
  const saved = process.env.DATABASE_URL
  if (url) process.env.DATABASE_URL = url
  try {
    return { halls: await withDb(async () => (await listAgenda(slug)).halls) }
  } catch (e) {
    if (!url) return { halls: null }
    if (/relation "(halls|sessions)" does not exist|no such table: (halls|sessions)/i.test(String(e.message))) {
      return { halls: null, warning: 'The database has no agenda tables yet (run `npm run setup`), so the config\'s halls are used.' }
    }
    throw new CliError(`Could not read the halls from the database: ${scrub(e.message || String(e), url)}`)
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

export async function run(argv, io) {
  try {
    const flags = parseFlags(argv, { event: { type: 'string' }, out: { type: 'string' } })
    if (!flags.event) throw new Error('--event is required')
    if (String(process.env.BADGE_SECRET || '').length < 16) throw new Error('BADGE_SECRET must be set (16+ characters), the same value the server has: a poster is signed with it')
    const config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE))
    const event = getEvent(config, flags.event)
    if (!event.modules.talkCheckin) throw new Error(`Talk check-in is off for ${event.slug}, so there are no hall posters to print.`)
    const found = await hallsFromDb(event.slug, io.cwd)
    if (found.warning) io.out(found.warning)
    let halls = found.halls
    if (!halls?.length) halls = Array.isArray(event.agenda) ? [] : event.agenda?.halls || []
    if (!halls.length) throw new Error(`${event.slug} has no halls: none in the database (run \`agenda import\` first) and none in the config's agenda.`)
    const site = String(config.site?.url || '').replace(/\/+$/, '')
    if (!site) throw new Error('site.url is not set in community.config.js, so a poster has no address to open.')
    const dir = resolve(io.cwd, flags.out || join('posters', event.slug))
    mkdirSync(dir, { recursive: true })
    const used = new Set()
    for (const h of halls) {
      let base = fileSafe(h.key)
      for (let n = 2; used.has(base); n++) base = `${fileSafe(h.key)}-${n}`
      used.add(base)
      for (const action of ['in', 'out']) {
        const qr = await QRCode.toString(`${site}/day?h=${encodeURIComponent(hallCode(event.slug, h.key, action))}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' })
        const inner = qr.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
        const view = /viewBox="([^"]+)"/.exec(qr)?.[1] || '0 0 33 33'
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1000" width="800" height="1000">
<rect width="800" height="1000" fill="#fff"/>
<text x="400" y="110" text-anchor="middle" font-family="sans-serif" font-size="56" font-weight="700">${esc(h.name)}</text>
<text x="400" y="400" text-anchor="middle" font-family="sans-serif" font-size="300" font-weight="800" fill="${action === 'in' ? '#1e8e3e' : '#c5221f'}">${action.toUpperCase()}</text>
<svg x="150" y="450" width="500" height="500" viewBox="${view}" shape-rendering="crispEdges">${inner}</svg>
</svg>
`
        writeFileSync(join(dir, `${base}-${action}.svg`), svg)
      }
    }
    io.out(`${event.slug}: ${halls.length * 2} posters (${halls.map((h) => h.name).join(', ')}, IN and OUT each) written to ${dir}`)
    return 0
  } catch (e) {
    if (e instanceof CliError) { io.err(e.message); return e.code }
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
}
