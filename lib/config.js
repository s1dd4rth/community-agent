// Loads and validates hackathon.config.js.
//
// Validation is strict and fails at startup, not at the moment a handler
// reaches for a missing field. The alternative — a config typo surfacing as
// `undefined` in an email subject line at 3 AM on event day — is exactly the
// class of failure this platform exists to prevent.
//
// Every error names the path that is wrong and what was expected, because the
// person hitting it is setting up their first event and has no mental model of
// the schema yet.

import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'

const errors = []
const fail = (path, expected, got) =>
  errors.push(`  ${path}: expected ${expected}${got === undefined ? ' (missing)' : `, got ${JSON.stringify(got)}`}`)

const isStr = (v) => typeof v === 'string' && v.trim().length > 0
const isArr = (v) => Array.isArray(v) && v.length > 0

function checkEvent(e = {}) {
  if (!isStr(e.name)) fail('event.name', 'a non-empty string', e.name)
  if (!isStr(e.timezone)) fail('event.timezone', 'an IANA timezone like "Asia/Kolkata"', e.timezone)
  if (!isStr(e.site)) fail('event.site', 'the public URL of the event site', e.site)
  for (const k of ['start', 'end']) {
    if (!isStr(e[k]) || Number.isNaN(Date.parse(e[k]))) fail(`event.${k}`, 'an ISO date like "2026-08-08"', e[k])
  }
  if (isStr(e.start) && isStr(e.end) && Date.parse(e.end) < Date.parse(e.start)) {
    fail('event.end', 'a date on or after event.start', e.end)
  }
}

function checkTracks(tracks) {
  if (!isArr(tracks)) return fail('tracks', 'a non-empty array', tracks)
  const ids = new Set()
  tracks.forEach((t, i) => {
    if (!isStr(t.id)) fail(`tracks[${i}].id`, 'a short slug', t.id)
    else if (ids.has(t.id)) fail(`tracks[${i}].id`, 'a unique id', t.id)
    else ids.add(t.id)
    if (!isStr(t.label)) fail(`tracks[${i}].label`, 'the name shown to participants', t.label)
  })
}

function checkRubric(r = {}) {
  if (!isArr(r.dimensions)) return fail('rubric.dimensions', 'a non-empty array', r.dimensions)
  let total = 0
  const ids = new Set()
  r.dimensions.forEach((d, i) => {
    if (!isStr(d.id)) fail(`rubric.dimensions[${i}].id`, 'a slug', d.id)
    else if (ids.has(d.id)) fail(`rubric.dimensions[${i}].id`, 'a unique id', d.id)
    else ids.add(d.id)
    if (!isStr(d.label)) fail(`rubric.dimensions[${i}].label`, 'a label', d.label)
    if (typeof d.weight !== 'number' || d.weight <= 0) fail(`rubric.dimensions[${i}].weight`, 'a positive number', d.weight)
    else total += d.weight
  })
  // Weights that do not sum to 1 produce a weighted total on a scale nobody
  // expects, and it is invisible until somebody compares two teams.
  if (errors.length === 0 && Math.abs(total - 1) > 0.001) {
    fail('rubric.dimensions[].weight', 'weights summing to 1', Number(total.toFixed(3)))
  }
}

function checkScanKinds(kinds) {
  if (kinds === undefined) return                     // optional module
  if (!isArr(kinds)) return fail('scanKinds', 'a non-empty array, or omit it', kinds)
  const ids = new Set(kinds.map((k) => k.id))
  kinds.forEach((k, i) => {
    if (!isStr(k.id)) fail(`scanKinds[${i}].id`, 'a slug', k.id)
    if (!isStr(k.label)) fail(`scanKinds[${i}].label`, 'a label a volunteer will read', k.label)
    // A prerequisite pointing at a kind that does not exist would refuse every
    // scan of that kind, for everybody, silently.
    if (k.prerequisite && !ids.has(k.prerequisite)) {
      fail(`scanKinds[${i}].prerequisite`, `one of: ${[...ids].join(', ')}`, k.prerequisite)
    }
  })
}

function checkMail(m = {}) {
  if (!isStr(m.from)) fail('mail.from', 'a From address like "Event <hello@example.org>"', m.from)
  const providers = ['resend', 'smtp', 'console']
  if (!providers.includes(m.provider)) fail('mail.provider', `one of ${providers.join(' | ')}`, m.provider)
}

export function validate(config) {
  errors.length = 0
  if (!config || typeof config !== 'object') {
    throw new Error('hackathon.config.js must export a configuration object as its default export.')
  }
  checkEvent(config.event)
  checkTracks(config.tracks)
  checkRubric(config.rubric)
  checkScanKinds(config.scanKinds)
  checkMail(config.mail)
  if (errors.length) {
    throw new Error(`hackathon.config.js is not valid:\n${errors.join('\n')}\n`)
  }
  return config
}

let cached = null

export async function loadConfig(file = process.env.HACKATHON_CONFIG || 'hackathon.config.js') {
  if (cached) return cached
  const path = resolve(process.cwd(), file)
  if (!existsSync(path)) {
    throw new Error(`No config at ${path}. Copy hackathon.config.example.js to hackathon.config.js and edit it.`)
  }
  const mod = await import(pathToFileURL(path).href)
  cached = validate(mod.default)
  return cached
}

export const _resetForTests = () => { cached = null }
