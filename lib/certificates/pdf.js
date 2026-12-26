// A certificate as a PDF, drawn on request with pdf-lib.
//
// No headless browser and nothing stored: the route (routes/certificate.js)
// calls renderCertificate() for each request, from the event's certificates
// config and the facts it just re-checked. An A4 landscape page: the
// background scaled to cover, the title, the name (shrunk to fit 80% of the
// width), the wording, and up to three signatories along the bottom.
//
// Standard Helvetica draws Latin names only. A name it cannot draw (Tamil,
// Devanagari, emoji) throws NeedsFont rather than printing blanks or a wrong
// glyph; `certificates.font` (a .ttf path) embeds a font that can. Paths in
// the config (font, background, signature) resolve from the working directory,
// as the rest of the config's paths do.
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'

const W = 841.89
const H = 595.28
const INK = rgb(0.13, 0.13, 0.16)
const MUTED = rgb(0.38, 0.38, 0.42)

/** A name the font cannot draw. Carries the name so a dry run can list the people. */
export class NeedsFont extends Error {
  constructor(name) {
    super(`The certificate font cannot draw the name ${JSON.stringify(name)}. Set certificates.font to a .ttf that has its letters.`)
    this.name = 'NeedsFont'
    this.personName = name
  }
}

/**
 * A configured file (font, background, signature) that is not on disk. Carries
 * the config key, so the route can log which one. On Vercel this is what a
 * path outside `assets/` becomes: only `assets/**` is deployed with the function.
 */
export class AssetMissing extends Error {
  constructor(key, file) {
    super(`${key} is ${JSON.stringify(file)}, which cannot be read here. Certificate assets must be under assets/ in the project (the only folder a Vercel deploy carries; see vercel.json).`)
    this.name = 'AssetMissing'
    this.key = key
    this.file = file
  }
}

// The file at `file` (relative to the working directory), or AssetMissing(key).
async function readAsset(key, file) {
  try {
    return await readFile(resolve(process.cwd(), file))
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR' || e?.code === 'EISDIR') throw new AssetMissing(key, file)
    throw e
  }
}

/**
 * Every file a kind's certificate reads, with the config key that names it
 * (relative to the event: "certificates.font", "certificates.kinds.<kind>.background", …).
 */
export function assetPaths(config, kind) {
  const k = config?.kinds?.[kind]
  const out = []
  if (config?.font) out.push({ key: 'certificates.font', file: config.font })
  if (k?.background) out.push({ key: `certificates.kinds.${kind}.background`, file: k.background })
  for (const [i, s] of (k?.signatories || []).slice(0, 3).entries()) {
    if (s.signature) out.push({ key: `certificates.kinds.${kind}.signatories[${i}].signature`, file: s.signature })
  }
  return out
}

/** Whether every character of `text` is in `font`. */
export function drawable(text, font) {
  const have = new Set(font.getCharacterSet())
  for (const ch of String(text)) if (!have.has(ch.codePointAt(0))) return false
  return true
}

// Control characters (a newline, a tab, a bell) have no glyph and make drawText
// throw: one space each, runs collapsed, ends trimmed.
const clean = (text) => String(text ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim()

const fill = (text, vars) => clean(String(text).replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m)))

// The certificate's fonts, embedded in `doc`: Helvetica, or the configured TTF.
async function embedFonts(doc, config) {
  doc.registerFontkit(fontkit)
  // @pdf-lib/fontkit's bundle uses generators compiled for an old runtime and
  // calls a global `regeneratorRuntime` that Node does not have. Latin text never
  // reaches it; shaping Tamil or Devanagari does, and throws without this.
  if (config.font) await import('regenerator-runtime/runtime.js')
  const font = config.font
    ? await doc.embedFont(await readAsset('certificates.font', config.font), { subset: true })
    : await doc.embedFont(StandardFonts.Helvetica)
  const bold = config.font ? font : await doc.embedFont(StandardFonts.HelveticaBold)
  return { font, bold }
}

/**
 * A check of many names against the font, loading it once: the send command's
 * dry run asks it about every person instead of rendering every certificate.
 * Answers exactly as renderCertificate() would (same clean-up, same font).
 *
 * @returns {Promise<(name: string) => boolean>} whether the font can draw the name
 */
export async function nameChecker(config) {
  const { font } = await embedFonts(await PDFDocument.create(), config || {})
  return (name) => drawable(clean(name), font)
}

/** The date printed on an event's certificates ("14 March 2027"): its last day. */
export const certificateDate = (event) => {
  const iso = event.end || event.start
  return !iso ? '' : new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`))
}

async function embedImage(doc, file, key) {
  const bytes = await readAsset(key, file)
  return extname(file).toLowerCase() === '.png' ? doc.embedPng(bytes) : doc.embedJpg(bytes)
}

// Words onto lines no wider than `max`.
function wrap(text, font, size, max) {
  const lines = []
  let line = ''
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word
    if (line && font.widthOfTextAtSize(next, size) > max) { lines.push(line); line = word } else line = next
  }
  if (line) lines.push(line)
  return lines
}

const centred = (page, text, font, size, y, color = INK) =>
  page.drawText(text, { x: (W - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color })

/**
 * @param {{ kind: string, name: string, eventTitle: string, date: string, talks?: number, config: object }} args
 *   `config` is the event's `certificates` block ({ kinds, font? }).
 * @returns {Promise<Uint8Array>} a one-page A4 landscape PDF
 * @throws {NeedsFont} when the name has characters the font cannot draw
 * @throws {AssetMissing} when a configured font, background or signature is not on disk
 */
export async function renderCertificate({ kind, name, eventTitle, date, talks = 0, config }) {
  const k = config?.kinds?.[kind]
  if (!k) throw new Error(`No certificate is configured for kind "${kind}"`)
  name = clean(name)
  const doc = await PDFDocument.create()
  const { font, bold } = await embedFonts(doc, config)

  if (!drawable(name, font)) throw new NeedsFont(name)
  const vars = { name, event_title: clean(eventTitle), date: clean(date), talks }
  const title = fill(k.title, vars)
  const wording = fill(k.wording, vars)
  const signatories = (k.signatories || []).slice(0, 3).map((s) => ({ ...s, name: clean(s.name), role: clean(s.role) }))
  for (const text of [title, wording, ...signatories.flatMap((s) => [s.name, s.role])]) {
    if (!drawable(text, font)) throw new Error(`The certificate text ${JSON.stringify(text)} has characters the font cannot draw. Set certificates.font.`)
  }

  const page = doc.addPage([W, H])
  if (k.background) {
    const img = await embedImage(doc, k.background, `certificates.kinds.${kind}.background`)
    const scale = Math.max(W / img.width, H / img.height)
    page.drawImage(img, { x: (W - img.width * scale) / 2, y: (H - img.height * scale) / 2, width: img.width * scale, height: img.height * scale })
  }

  centred(page, title, bold, 34, H - 150)
  let size = 54
  while (size > 8 && bold.widthOfTextAtSize(name, size) > W * 0.8) size -= 1
  centred(page, name, bold, size, H - 250)
  const lines = wrap(wording, font, 17, W * 0.7)
  lines.forEach((line, i) => centred(page, line, font, 17, H - 300 - i * 24, MUTED))

  const slot = W / (signatories.length + 1)
  for (const [i, s] of signatories.entries()) {
    const cx = slot * (i + 1)
    if (s.signature) {
      const img = await embedImage(doc, s.signature, `certificates.kinds.${kind}.signatories[${i}].signature`)
      const h = Math.min(50, img.height)
      const w = (img.width / img.height) * h
      page.drawImage(img, { x: cx - w / 2, y: 112, width: w, height: h })
    }
    page.drawLine({ start: { x: cx - 80, y: 108 }, end: { x: cx + 80, y: 108 }, thickness: 0.8, color: MUTED })
    page.drawText(s.name, { x: cx - bold.widthOfTextAtSize(s.name, 13) / 2, y: 90, size: 13, font: bold, color: INK })
    page.drawText(s.role, { x: cx - font.widthOfTextAtSize(s.role, 11) / 2, y: 74, size: 11, font, color: MUTED })
  }
  return doc.save({ useObjectStreams: false })
}
