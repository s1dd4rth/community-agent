// The certificate PDF, drawn on request: what it contains, what it refuses to
// draw, and that the signed link re-checks eligibility every time it is opened.
//
// The images are made here, at test time, and nothing binary is committed. The
// Tamil half needs a real font: CA_TEST_TAMIL_FONT, or a known system path, and
// is skipped with a message when none embeds.
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { PGlite } from '@electric-sql/pglite'
import { PDFDocument, StandardFonts, PDFName, PDFDict, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { _setDbForTests } from '../lib/db.js'
import { ensureForConfig } from '../lib/schema.js'

const dir = mkdtempSync(join(tmpdir(), 'cert-pdf-'))
after(() => rmSync(dir, { recursive: true, force: true }))

// A flat-colour PNG, built from its chunks.
function crc32(buf) {
  let c = ~0
  for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) }
  return ~c >>> 0
}
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
function png(w, h, [r, g, b]) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}
// The smallest well-formed JPEG there is (1x1), stretched by "cover" to the page.
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
const signature = join(dir, 'signature.png')
const background = join(dir, 'background.jpg')
writeFileSync(signature, png(60, 20, [20, 20, 90]))
writeFileSync(background, JPG)

const kinds = {
  participation: {
    rule: { door: true },
    title: 'Certificate of Participation',
    wording: '{{name}} took part in {{event_title}} on {{date}} and attended {{talks}} talks.',
    signatories: [
      { name: 'A. Organiser', role: 'Lead organiser', signature },
      { name: 'B. Host', role: 'Venue host' },
      { name: 'C. Mentor', role: 'Programme chair', signature },
    ],
    background,
  },
}
const cfg = (font) => ({
  timezone: 'Asia/Kolkata',
  site: { name: 'Example Community', url: 'https://example.org' },
  mail: { from: 'Example <hello@example.org>', provider: 'console' },
  events: [{ slug: 'example-conf-27', type: 'conference', title: 'Example Conf', start: '2027-03-14', certificates: { kinds, ...(font ? { font } : {}) } }],
})
process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(cfg())
process.env.BADGE_SECRET = 'certificate-pdf-secret-long-enough'
const { handle } = await import('../lib/http/app.js')
const { renderCertificate, drawable, NeedsFont } = await import('../lib/certificates/pdf.js')
const { certificateUrl, verifyCertificate } = await import('../lib/certificates/link.js')
const { isEligible, eligible } = await import('../lib/certificates/eligible.js')

const args = (over = {}) => ({ kind: 'participation', name: 'Asha Rao', eventTitle: 'Example Conf', date: '14 March 2027', talks: 3, config: { kinds }, ...over })
// Helvetica text is written as hex glyph codes in the content stream.
const hex = (s) => Buffer.from(s, 'latin1').toString('hex').toUpperCase()
// The page's content stream, inflated: pdf-lib compresses it.
function stream(pdf) {
  const doc = Buffer.from(pdf)
  return PDFDocument.load(doc).then((d) => {
    const out = []
    for (const [, obj] of d.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream && !obj.dict.get(PDFName.of('Type'))) out.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1'))
    }
    return out.join('\n')
  })
}

test('a certificate renders as a one-page PDF that starts with %PDF and contains the name', async () => {
  const pdf = await renderCertificate(args())
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), '%PDF-')
  const doc = await PDFDocument.load(pdf)
  assert.equal(doc.getPageCount(), 1)
  const { width, height } = doc.getPage(0).getSize()
  assert.ok(width > height, 'landscape')
  assert.ok(Math.abs(width - 841.89) < 0.1 && Math.abs(height - 595.28) < 0.1, 'A4')
  const text = await stream(pdf)
  assert.ok(text.includes(hex('Asha Rao')), 'the name is in the page')
  assert.ok(text.includes(hex('Certificate of Participation')))
})

test('a long name shrinks to fit', async () => {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.HelveticaBold)
  const long = 'Venkataramanasubramaniam Chandrasekharaiyer Lakshminarayanan'
  assert.ok(font.widthOfTextAtSize(long, 54) > 841.89 * 0.8, 'would not fit at full size')
  const pdf = await renderCertificate(args({ name: long }))
  // The size is the number before Tf in the content stream just ahead of the name.
  const text = await stream(pdf)
  const at = text.indexOf(hex(long.slice(0, 20)))
  assert.ok(at > 0, 'the whole name is drawn')
  const sizes = [...text.slice(0, at).matchAll(/\/\S+ ([\d.]+) Tf/g)].map((m) => Number(m[1]))
  const size = sizes.at(-1)
  assert.ok(size < 54, `shrunk (${size})`)
  assert.ok(font.widthOfTextAtSize(long, size) <= 841.89 * 0.8, 'fits 80% of the width')
})

test('every character a name needs must be in the font', async () => {
  const doc = await PDFDocument.create()
  const helv = await doc.embedFont(StandardFonts.Helvetica)
  assert.equal(drawable('Asha Rao-Nair', helv), true)
  assert.equal(drawable('José Núñez', helv), true)
  assert.equal(drawable('ஆஷா ராவ்', helv), false)
  assert.equal(drawable('Asha 🎉', helv), false)
})

// The font is looked for on the person's own machine; none is committed.
const FONT_PATHS = [
  process.env.CA_TEST_TAMIL_FONT,
  join(homedir(), 'Library/Fonts/TiroTamil-Regular.ttf'),
  '/usr/share/fonts/truetype/noto/NotoSansTamil-Regular.ttf',
  '/usr/share/fonts/noto/NotoSansTamil-Regular.ttf',
  '/usr/share/fonts/truetype/lohit-tamil/Lohit-Tamil.ttf',
  '/System/Library/Fonts/Supplemental/Tamil Sangam MN.ttc',
].filter(Boolean)

async function tamilFont() {
  for (const p of FONT_PATHS) {
    if (!existsSync(p)) continue
    try {
      const d = await PDFDocument.create()
      d.registerFontkit(fontkit)
      const f = await d.embedFont(readFileSync(p), { subset: true })
      if (drawable('ஆஷா ராவ்', f)) return p
    } catch { /* a .ttc collection or a font without Tamil: try the next */ }
  }
  return null
}

const TAMIL = 'ஆஷா ராவ்'

test('a Tamil name with the default font throws NeedsFont', async () => {
  await assert.rejects(renderCertificate(args({ name: TAMIL })), (e) => {
    assert.ok(e instanceof NeedsFont)
    assert.equal(e.personName, TAMIL)
    return true
  })
})

// Every font dictionary in the file, with its descriptor's embedded file stream if it has one.
function fonts(doc) {
  const out = []
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('Font')) continue
    const descRef = obj.get(PDFName.of('FontDescriptor'))
    const desc = descRef && doc.context.lookup(descRef, PDFDict)
    out.push({
      base: obj.get(PDFName.of('BaseFont'))?.toString(),
      subtype: obj.get(PDFName.of('Subtype'))?.toString(),
      embedded: Boolean(desc && (desc.get(PDFName.of('FontFile2')) || desc.get(PDFName.of('FontFile3')))),
    })
  }
  return out
}
// The hex strings shown with Tj/TJ, in order.
const shown = (text) => [...text.matchAll(/<([0-9A-F]+)>\s*Tj/g)].map((m) => m[1])

test('with a TTF a Tamil name is really drawn: embedded font, selected, text shown', async (t) => {
  const font = await tamilFont()
  if (!font) return t.skip('no Tamil TTF found: set CA_TEST_TAMIL_FONT to a .ttf path to run the embedding half')
  // The wording carries no {{name}}, so the only place the name can appear is its own line.
  const bare = { participation: { ...kinds.participation, wording: 'took part in {{event_title}}.' } }
  const pdf = await renderCertificate(args({ name: TAMIL, config: { kinds: bare, font } }))
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), '%PDF-')
  const doc = await PDFDocument.load(pdf)
  assert.equal(doc.getPageCount(), 1)

  const embedded = fonts(doc).filter((f) => f.embedded)
  assert.ok(embedded.length >= 1, 'a font file is embedded')
  assert.ok(embedded.every((f) => f.base), 'with a BaseFont')

  const text = await stream(pdf)
  const selected = [...text.matchAll(/\/(\S+) [\d.]+ Tf/g)].map((m) => m[1])
  assert.ok(selected.length > 0, 'the content selects a font')
  const res = doc.getPage(0).node.Resources().lookup(PDFName.of('Font'), PDFDict)
  assert.ok(selected.every((n) => res.has(PDFName.of(n))), 'the selected font is one the page carries')
  const ops = shown(text)
  assert.ok(ops.length >= 9, `title, name, wording and six signatory lines are shown (${ops.length})`)

  // The name's own glyphs are in the stream: a different Tamil name changes what is shown,
  // and what it adds is a run of real glyphs, not an empty string.
  const other = shown(await stream(await renderCertificate(args({ name: 'ராம் குமார்', config: { kinds: bare, font } }))))
  const mine = ops.filter((h) => !other.includes(h))
  assert.ok(mine.length >= 1 && mine.every((h) => h.length >= 8), 'the name is drawn with its own glyphs')
})

test('control characters in a name are normalised to spaces, never a crash', async () => {
  const pdf = await renderCertificate(args({ name: '  Asha\n\tRao\u0007 ' }))
  const text = await stream(pdf)
  assert.ok(text.includes(hex('Asha Rao')), 'drawn as "Asha Rao"')
})

test('a certificate with no date renders, with the date empty', async () => {
  const pdf = await renderCertificate(args({ date: undefined }))
  const text = await stream(pdf)
  assert.ok(!text.includes(hex('undefined')))
  assert.ok(text.includes(hex('Asha Rao')))
})

// ── the route ──────────────────────────────────────────────────────────────

let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureForConfig(cfg())
})
beforeEach(async () => {
  await pg.exec('delete from checkins; delete from registrations')
})

const SLUG = 'example-conf-27'
const reg = async (name, status = 'confirmed') =>
  String((await pg.query('insert into registrations (email, name, event_slug, status) values ($1, $2, $3, $4) returning id', [`${name.split(' ')[0].toLowerCase()}@example.org`, name, SLUG, status])).rows[0].id)
const door = (id) => pg.query("insert into checkins (registration_id, event_slug, desk) values ($1, $2, 'Front door')", [id, SLUG])
const ask = (path) => handle(new Request(`https://example.org${path}`))
const link = (subject, over = {}) => {
  const u = new URL(certificateUrl('https://example.org/', { event: SLUG, kind: 'participation', subject, ...over }))
  return u.pathname + u.search
}

test('the link verifies only for the event, kind and subject it was signed for', () => {
  const u = new URL(certificateUrl('https://example.org', { event: SLUG, kind: 'participation', subject: 'reg:7' }))
  const p = (k) => u.searchParams.get(k)
  assert.equal(verifyCertificate({ event: p('e'), kind: p('k'), subject: p('u') }, p('s')), true)
  assert.equal(verifyCertificate({ event: p('e'), kind: p('k'), subject: 'reg:8' }, p('s')), false)
  assert.equal(verifyCertificate({ event: p('e'), kind: 'speaker', subject: p('u') }, p('s')), false)
  assert.equal(verifyCertificate({ event: 'other', kind: p('k'), subject: p('u') }, p('s')), false)
})

test('isEligible answers the same as eligible() for one person', async () => {
  const a = await reg('Asha Rao'); const b = await reg('Bala Iyer')
  await door(a)
  const all = (await eligible(SLUG, 'participation')).people.map((p) => p.subject)
  assert.deepEqual(all, [`reg:${a}`])
  assert.equal((await isEligible(SLUG, 'participation', `reg:${a}`)).name, 'Asha Rao')
  assert.equal(await isEligible(SLUG, 'participation', `reg:${b}`), null)
  assert.equal(await isEligible(SLUG, 'participation', `vol:${a}`), null, 'a subject of another kind is nobody')
})

test('the route serves the PDF to an eligible person', async () => {
  const id = await reg('Asha Rao'); await door(id)
  const res = await ask(link(`reg:${id}`))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  assert.equal(res.headers.get('content-disposition'), `inline; filename="${SLUG}-participation.pdf"`)
  const pdf = Buffer.from(await res.arrayBuffer())
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  assert.ok((await stream(pdf)).includes(hex('Asha Rao')))
})

test('the route re-checks eligibility', async () => {
  const id = await reg('Asha Rao'); await door(id)
  const path = link(`reg:${id}`)
  assert.equal((await ask(path)).status, 200)
  await pg.query('delete from checkins where registration_id = $1', [id]) // a correction
  assert.equal((await ask(path)).status, 404, 'ineligible now')
  await door(id)
  assert.equal((await ask(path)).status, 200)
  await pg.query("update registrations set status = 'cancelled' where id = $1", [id])
  assert.equal((await ask(path)).status, 404, 'a cancelled pass')
})

test('a bad signature is 404, not 401, and the body matches an unknown path', async () => {
  const id = await reg('Asha Rao'); await door(id)
  const missing = await ask('/api/nothing-here')
  assert.equal(missing.status, 404)
  const want = JSON.stringify(await missing.json())
  const forged = link(`reg:${id}`).replace(/s=[0-9a-f]+/, 's=deadbeefdeadbeef')
  const other = link(`reg:${id}`, { kind: 'speaker' }).replace('k=speaker', 'k=participation')
  const noEvent = link(`reg:${id}`, { event: 'nowhere' })
  const unconfigured = link(`reg:${id}`, { kind: 'volunteer' })
  for (const path of [forged, other, noEvent, unconfigured, '/certificate', '/certificate?e=x&k=y&u=z&s=']) {
    const res = await ask(path)
    assert.equal(res.status, 404, path)
    assert.equal(JSON.stringify(await res.json()), want, path)
  }
})

test('a Tamil-named eligible person gets the shared 404 with the default font', async () => {
  const id = await reg(TAMIL); await door(id)
  const want = JSON.stringify(await (await ask('/api/nothing-here')).json())
  const res = await ask(link(`reg:${id}`))
  assert.equal(res.status, 404)
  assert.equal(JSON.stringify(await res.json()), want)
})

test('an event with certificates switched off is 404 for a correctly signed link', async () => {
  const id = await reg('Asha Rao'); await door(id)
  const path = link(`reg:${id}`)
  assert.equal((await ask(path)).status, 200)
  const saved = process.env.COMMUNITY_CONFIG_JSON
  const off = cfg()
  off.events[0].modules = { certificates: false }
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(off)
  try {
    const want = JSON.stringify(await (await ask('/api/nothing-here')).json())
    const res = await ask(path)
    assert.equal(res.status, 404)
    assert.equal(JSON.stringify(await res.json()), want)
  } finally {
    process.env.COMMUNITY_CONFIG_JSON = saved
  }
})

// ── a configured asset that is not on disk (on Vercel: not in assets/**) ──────
// Better the shared 404 and a log line that names the config key than an
// unhandled 500 on every certificate link.
const withConfig = async (mutate, fn) => {
  const saved = process.env.COMMUNITY_CONFIG_JSON
  const c = cfg()
  mutate(c.events[0].certificates)
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(c)
  const { _resetForTests: resetConfig } = await import('../lib/config.js')
  resetConfig()
  const logged = []
  const realError = console.error
  console.error = (...a) => logged.push(a.join(' '))
  try { await fn(logged) } finally { console.error = realError; process.env.COMMUNITY_CONFIG_JSON = saved; resetConfig() }
}

for (const [label, key, mutate] of [
  ['a font', 'certificates.font', (c) => { c.font = join(dir, 'gone.ttf') }],
  ['a background', 'certificates.kinds.participation.background', (c) => { c.kinds = { ...c.kinds, participation: { ...c.kinds.participation, background: join(dir, 'gone.jpg') } } }],
  ['a signature', 'certificates.kinds.participation.signatories[0].signature', (c) => {
    const k = c.kinds.participation
    c.kinds = { ...c.kinds, participation: { ...k, signatories: k.signatories.map((s, i) => (i === 0 ? { ...s, signature: join(dir, 'gone.png') } : s)) } }
  }],
]) {
  test(`${label} missing from disk is the shared 404 and a log naming ${key}`, async () => {
    const id = await reg('Asha Rao'); await door(id)
    const want = JSON.stringify(await (await ask('/api/nothing-here')).json())
    await withConfig(mutate, async (logged) => {
      const res = await ask(link(`reg:${id}`))
      assert.equal(res.status, 404)
      assert.equal(JSON.stringify(await res.json()), want)
      assert.ok(logged.some((l) => l.includes(key) && l.includes('gone.')), `logged: ${logged.join(' | ')}`)
    })
  })
}

test('vercel.json ships assets/** with the function, next to dist/**', () => {
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  const inc = v.functions['api/index.js'].includeFiles
  assert.match(inc, /dist/)
  assert.match(inc, /assets/)
})
