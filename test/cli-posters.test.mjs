// `community-agent posters`: one SVG per hall per action, signed, and no database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests, _resetForTests } from '../lib/db.js'
import { ensureAgendaSchema } from '../lib/schema.js'
import { upsertAgenda } from '../lib/agenda.js'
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

test('posters prints halls that exist only in the database, with safe file names', async () => {
  process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
  const pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, x, i) => a + x + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  try {
    await ensureAgendaSchema()
    await upsertAgenda('summit', { halls: [{ key: 'room/3 b', name: 'Room 3B' }], sessions: [] }, { source: 'sessionize' })
    const i = io()
    assert.equal(await main(['posters', '--event', 'summit', '--out', 'out'], i), 0, i.errors.join('\n'))
    assert.deepEqual(readdirSync(join(i.cwd, 'out')).sort(), ['room_3_b-in.svg', 'room_3_b-out.svg'])
    assert.match(readFileSync(join(i.cwd, 'out', 'room_3_b-in.svg'), 'utf8'), /Room 3B/)
  } finally {
    _resetForTests()
  }
})

test('posters stops, and writes nothing, when the database cannot be read', async () => {
  process.env.BADGE_SECRET = 'test-badge-secret-long-enough'
  _resetForTests()
  const saved = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'pglite:/dev/null/not-a-database'
  try {
    const i = io()
    assert.equal(await main(['posters', '--event', 'summit', '--out', 'out'], i), 1)
    assert.match(i.errors.join('\n'), /Could not read the halls from the database/)
    assert.equal(existsSync(join(i.cwd, 'out')), false, 'no files written')
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  }
})
