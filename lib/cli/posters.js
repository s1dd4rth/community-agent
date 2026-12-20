// `community-agent posters --event <slug> [--out <dir>]`: one SVG per hall per action, to print and
// stick on the door. Each has the hall's name, IN or OUT in large type, and the QR of the signed hall
// code as a `/day?h=` link, so a phone's own camera opens the day app and a pass already saved there
// checks in. Halls come from the event's config agenda. Writes files only, and reaches no database.
import { resolve, join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import QRCode from 'qrcode'
import { readConfigModule } from '../config.js'
import { getEvent } from '../events.js'
import { hallCode } from '../talks.js'
import { CONFIG_FILE, parseFlags } from './project.js'

export const USAGE = 'community-agent posters --event <slug> [--out <dir>]'
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

export async function run(argv, io) {
  try {
    const flags = parseFlags(argv, { event: { type: 'string' }, out: { type: 'string' } })
    if (!flags.event) throw new Error('--event is required')
    if (String(process.env.BADGE_SECRET || '').length < 16) throw new Error('BADGE_SECRET must be set (16+ characters), the same value the server has: a poster is signed with it')
    const config = await readConfigModule(resolve(io.cwd, process.env.COMMUNITY_CONFIG || CONFIG_FILE))
    const event = getEvent(config, flags.event)
    const halls = Array.isArray(event.agenda) ? [] : event.agenda?.halls || []
    if (!event.modules.talkCheckin || !halls.length) throw new Error(`${event.slug} has no talk check-in with halls in its config agenda, so there is nothing to print.`)
    const site = String(config.site?.url || '').replace(/\/+$/, '')
    if (!site) throw new Error('site.url is not set in community.config.js, so a poster has no address to open.')
    const dir = resolve(io.cwd, flags.out || join('posters', event.slug))
    mkdirSync(dir, { recursive: true })
    for (const h of halls) {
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
        writeFileSync(join(dir, `${h.key}-${action}.svg`), svg)
      }
    }
    io.out(`${event.slug}: ${halls.length * 2} posters (${halls.map((h) => h.name).join(', ')}, IN and OUT each) written to ${dir}`)
    return 0
  } catch (e) {
    io.err(`${e.message}\n\nUsage: ${USAGE}`)
    return 2
  }
}
