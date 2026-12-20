// `community-agent posters`: one SVG per hall per action, signed, and no database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../lib/cli/index.js'

process.env.COMMUNITY_CONFIG_JSON = JSON.stringify({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [{
    slug: 'summit', type: 'conference', title: 'Example Summit', start: '2999-03-06',
    agenda: { halls: [{ key: 'main', name: 'Main Hall' }, { key: 'studio', name: 'Studio' }], sessions: [{ hall: 'main', start: '10:00', end: '10:45', title: 'Opening' }] },
  }],
})

const io = () => { const lines = []; const errors = []; return { cwd: mkdtempSync(join(tmpdir(), 'posters-')), lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }

test('posters writes IN and OUT for every hall', async () => {
  process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
  const i = io()
  assert.equal(await main(['posters', '--event', 'summit', '--out', 'out'], i), 0, i.errors.join('\n'))
  const dir = join(i.cwd, 'out')
  assert.deepEqual(readdirSync(dir).sort(), ['main-in.svg', 'main-out.svg', 'studio-in.svg', 'studio-out.svg'])
  const svg = readFileSync(join(dir, 'main-in.svg'), 'utf8')
  assert.match(svg, /Main Hall/)
  assert.match(svg, />IN</)
  assert.match(readFileSync(join(dir, 'studio-out.svg'), 'utf8'), />OUT</)
})

test('posters refuses without a signing secret, and for an event with no halls', async () => {
  process.env.BADGE_SECRET = ''
  const a = io()
  assert.equal(await main(['posters', '--event', 'summit'], a), 2)
  assert.match(a.errors.join(), /BADGE_SECRET/)
  process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
  const b = io()
  assert.equal(await main(['posters', '--event', 'nope'], b), 2)
})
