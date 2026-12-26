import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests, _resetForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { parseCsv } from '../lib/csv.js'
import { planImport, applyImport } from '../lib/import.js'
import { main } from '../lib/cli/index.js'

const fixture = (n) => readFileSync(new URL(`./fixtures/import/${n}`, import.meta.url), 'utf8')
const ticket9 = JSON.parse(readFileSync(new URL('../docs/import-mappings/ticket9.json', import.meta.url), 'utf8'))

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureSchema()
})
beforeEach(async () => { await pg.exec('delete from registrations') })
const rows = async (q) => (await pg.query(q)).rows

test('BOM, CRLF, quoted commas and newlines, blank trailing rows parse', () => {
  const text = '﻿Name,Email,Note\r\n"Doe, Asha",a@example.org,"said ""hi""\nand left"\r\n,,\r\n\r\n'
  assert.deepEqual(parseCsv(text), [
    { Name: 'Doe, Asha', Email: 'a@example.org', Note: 'said "hi"\nand left' },
  ])
})

test('headers match regardless of case and spacing', async () => {
  const csv = parseCsv(' receipt ,NAME, email \nR1,Asha,a@example.org\n')
  const plan = await planImport({ eventSlug: 'e1', rows: csv, mapping: ticket9 })
  assert.equal(plan.add.length, 1)
  assert.equal(plan.add[0].email, 'a@example.org')
})

test('repeated ticket ids get -2 and -3 suffixes', async () => {
  const csv = parseCsv('Receipt,Name,Email\nR1,A,a@example.org\nR1,B,b@example.org\nR1,C,c@example.org\n')
  const plan = await planImport({ eventSlug: 'e1', rows: csv, mapping: ticket9 })
  assert.deepEqual(plan.add.map((r) => r.externalId), ['ticket9:e1:R1', 'ticket9:e1:R1-2', 'ticket9:e1:R1-3'])
})

test('re-importing the same file adds nothing', async () => {
  const csv = parseCsv(fixture('ticket9.csv'))
  const first = await planImport({ eventSlug: 'e1', rows: csv, mapping: ticket9 })
  assert.deepEqual(await applyImport(first), { added: 3 })
  const again = await planImport({ eventSlug: 'e1', rows: csv, mapping: ticket9 })
  assert.equal(again.add.length, 0)
  assert.equal(again.already, 3)
  assert.deepEqual(await applyImport(again), { added: 0 })
  const [r] = await rows("select source, status, event_slug, payload from registrations where email='asha@example.org'")
  assert.equal(r.source, 'ticket9')
  assert.equal(r.status, 'confirmed')
  assert.equal(r.event_slug, 'e1')
})

test('the same ticket id in two events makes two registrations', async () => {
  const csv = parseCsv(fixture('ticket9.csv'))
  await applyImport(await planImport({ eventSlug: 'e1', rows: csv, mapping: ticket9 }))
  await applyImport(await planImport({ eventSlug: 'e2', rows: csv, mapping: ticket9 }))
  const [{ n }] = await rows('select count(*)::int as n from registrations')
  assert.equal(n, 6)
})

test('two sources with the same id make two registrations', async () => {
  const csv = parseCsv(fixture('ticket9.csv'))
  await applyImport(await planImport({ eventSlug: 'e1', rows: csv, mapping: ticket9 }))
  await applyImport(await planImport({ eventSlug: 'e1', rows: csv, mapping: { ...ticket9, source: 'konfhub' } }))
  const [{ n }] = await rows('select count(*)::int as n from registrations')
  assert.equal(n, 6)
})

test('typos are flagged, not fixed', async () => {
  const plan = await planImport({ eventSlug: 'e1', rows: parseCsv(fixture('messy.csv')), mapping: ticket9 })
  assert.deepEqual(plan.typos, [{ row: 2, email: 'esha@example.con', suggestion: 'esha@example.com' }])
  assert.ok(plan.add.some((r) => r.email === 'esha@example.con'))
  assert.deepEqual(plan.invalid.map((r) => [r.row, r.reason]), [[3, 'not an email address'], [5, 'no ticket id']])
  await applyImport(plan)
  const [{ n }] = await rows("select count(*)::int as n from registrations where email = 'esha@example.con'")
  assert.equal(n, 1)
})

test('a literal id that collides with a generated suffix is reported, not dropped silently', async () => {
  const csv = parseCsv('Receipt,Name,Email\nR1,A,a@example.org\nR1,B,b@example.org\nR1-2,C,c@example.org\n')
  const plan = await planImport({ eventSlug: 'e1', rows: csv, mapping: ticket9 })
  assert.equal(plan.add.length, 2)
  assert.deepEqual(plan.invalid, [{ row: 3, reason: 'duplicate ticket id' }])
})

test('keep copies named columns into the payload', async () => {
  const plan = await planImport({ eventSlug: 'e1', rows: parseCsv(fixture('ticket9.csv')), mapping: { ...ticket9, keep: ['ticket type'] } })
  assert.deepEqual(plan.add[0].payload, { 'ticket type': 'Pro' })
})

// --- the command ---------------------------------------------------------

let dir
const savedJson = process.env.COMMUNITY_CONFIG_JSON
const config = (importOn) => JSON.stringify({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [{ slug: 'summit', type: 'conference', title: 'Summit', start: '2027-03-06', end: '2027-03-06', modules: { import: importOn } }],
})
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'community-import-')); process.env.COMMUNITY_CONFIG_JSON = config(true) })
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  if (savedJson === undefined) delete process.env.COMMUNITY_CONFIG_JSON
  else process.env.COMMUNITY_CONFIG_JSON = savedJson
})
const io = () => { const lines = []; const errors = []; return { cwd: dir, lines, errors, out: (l) => lines.push(l), err: (l) => errors.push(l) } }
const csvPath = new URL('./fixtures/import/messy.csv', import.meta.url).pathname
const args = (...extra) => ['import', '--event', 'summit', '--csv', csvPath, '--map', 'ticket9', ...extra]

test('import refuses an event without the import feature', async () => {
  process.env.COMMUNITY_CONFIG_JSON = config(false)
  const t = io()
  assert.equal(await main(args(), t), 1)
  assert.match(t.errors.join('\n'), /import feature is off for summit/)
  const [{ n }] = await rows('select count(*)::int as n from registrations')
  assert.equal(n, 0)
})

test('import is a dry run without --commit, and names no one', async () => {
  const t = io()
  assert.equal(await main(args(), t), 0)
  const out = t.lines.join('\n')
  assert.match(out, /3 of 5 would be added/)
  assert.match(out, /row 3: not an email address \(not-an-email\)/)
  assert.match(out, /row 2: esha@example\.con, did you mean esha@example\.com/)
  assert.doesNotMatch(out, /Invented/)
  const [{ n }] = await rows('select count(*)::int as n from registrations')
  assert.equal(n, 0)
})

test('import --commit adds, and a second run reports them already imported', async () => {
  const a = io()
  assert.equal(await main(args('--commit'), a), 0)
  assert.equal(a.lines[0], 'Added 3 of 5 rows. Already imported 0. Skipped 2 invalid.')
  const b = io()
  assert.equal(await main(args('--commit'), b), 0)
  assert.equal(b.lines[0], 'Added 0 of 5 rows. Already imported 3. Skipped 2 invalid.')
})

test('import without its flags is a usage error', async () => {
  const t = io()
  assert.equal(await main(['import', '--event', 'summit'], t), 2)
})

test('an unverified mapping says so in the dry run and on commit', async () => {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(dir, 'm.json'), JSON.stringify({ ...ticket9, source: 'konfhub', _unverified: true }))
  for (const extra of [[], ['--commit']]) {
    const t = io()
    assert.equal(await main(['import', '--event', 'summit', '--csv', csvPath, '--map', 'm.json', ...extra], t), 0)
    assert.ok(t.lines.includes('This mapping has not been checked against a real konfhub export; compare its columns with your file first.'))
  }
})

test('the config comes from the project directory', async () => {
  const { writeFileSync } = await import('node:fs')
  delete process.env.COMMUNITY_CONFIG_JSON
  const saved = process.env.COMMUNITY_CONFIG
  delete process.env.COMMUNITY_CONFIG
  writeFileSync(join(dir, 'community.config.js'), `export default ${config(true)}\n`)
  try {
    const t = io()
    assert.equal(await main(args(), t), 0)
  } finally { if (saved !== undefined) process.env.COMMUNITY_CONFIG = saved }
})

// m8. Two headers that normalise to one key ("Email" and "E mail"): lookup
// keeps the last, and the other column was silently never read.
test('m8: the dry run warns when two CSV headers read as the same column', async () => {
  const { writeFileSync } = await import('node:fs')
  const path = join(dir, 'clash.csv')
  writeFileSync(path, 'Receipt,Name,Email,E mail\nR1,Asha Rao,asha@example.org,old@example.org\n')
  const plan = await planImport({ eventSlug: 'summit', rows: parseCsv(readFileSync(path, 'utf8')), mapping: ticket9 })
  assert.deepEqual(plan.collisions, [{ key: 'email', headers: ['Email', 'E mail'] }])
  const t = io()
  assert.equal(await main(['import', '--event', 'summit', '--csv', path, '--map', 'ticket9'], t), 0, t.errors.join('\n'))
  assert.ok(t.lines.includes('Warning: the headers "Email" and "E mail" read as the same column ("email"), so only "E mail" is used. Rename one in the export if both matter.'),
    t.lines.join('\n'))
  // A clean file says nothing of the kind.
  const clean = io()
  assert.equal(await main(args(), clean), 0)
  assert.doesNotMatch(clean.lines.join('\n'), /read as the same column/)
})
