// The certificate rule language: who earns a participation certificate.
//
// A rule is written in config and read here, once, into a small tree:
//
//   { door: true }                    checked in at the door
//   { talks: 3 }                      at least 3 countable talks attended
//   { talks: 3, of: 'all' }           every countable talk in the agenda
//   { anyOf: [rule, …] }              any one of them
//   { allOf: [rule, …] }              all of them
//
// TALKS, NEVER MINUTES. A day that runs late makes a minutes rule unfair, so the
// grammar has no minutes at all and a rule that names one is refused with the
// reason. Attendance is "checked in to the talk" (lib/day.js talksAttended).
//
// This file is pure: no database, no config loading. `facts` come from
// eligible.js, and checkCertificates() is the validation config.js calls.
import { extname } from 'node:path'

const KINDS = ['participation', 'volunteer', 'speaker']
const IMAGE = ['.png', '.jpg', '.jpeg']
const MINUTES = (path) => `${path}: rules count talks, not minutes (a day that runs late makes a minutes rule unfair)`
const GRAMMAR = '{ door: true }, { talks: N }, { talks: N, of: "all" }, { anyOf: [...] } or { allOf: [...] }'

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v) => typeof v === 'string' && v.trim().length > 0

/**
 * Reads a raw config rule into a tree, or throws an Error whose message starts
 * with the path of the part that is wrong. `modules` (an event's resolved
 * features), when given, also refuses a door rule with check-in off and a talk
 * rule with talk check-in off, naming the feature.
 */
export function parseRule(raw, path, { modules } = {}) {
  if (!isObj(raw)) throw new Error(`${path}: expected a rule like ${GRAMMAR}, got ${JSON.stringify(raw)}`)
  const keys = Object.keys(raw)
  if (keys.some((k) => /minute/i.test(k))) throw new Error(MINUTES(path))
  const known = keys.filter((k) => ['door', 'talks', 'anyOf', 'allOf'].includes(k))
  const unknown = keys.filter((k) => !['door', 'talks', 'of', 'anyOf', 'allOf'].includes(k))
  if (unknown.length) throw new Error(`${path}: unknown rule key ${JSON.stringify(unknown[0])}; expected ${GRAMMAR}`)
  if (known.length !== 1) throw new Error(`${path}: expected exactly one of door, talks, anyOf, allOf, got ${keys.length ? keys.join(', ') : 'an empty rule'}`)
  if (keys.includes('of') && !keys.includes('talks')) throw new Error(`${path}.of: "of" only goes with talks`)

  const [kind] = known
  if (kind === 'door') {
    if (raw.door !== true) throw new Error(`${path}.door: expected true, got ${JSON.stringify(raw.door)}`)
    if (modules && !modules.checkin) throw new Error(`${path}.door: a door rule needs the checkin feature, which is off for this event`)
    return { type: 'door' }
  }
  if (kind === 'talks') {
    if (!Number.isInteger(raw.talks) || raw.talks < 1) throw new Error(`${path}.talks: expected a whole number of talks, 1 or more, got ${JSON.stringify(raw.talks)}`)
    if (raw.of !== undefined && raw.of !== 'all') throw new Error(`${path}.of: expected "all", or omit it, got ${JSON.stringify(raw.of)}`)
    if (modules && !modules.talkCheckin) throw new Error(`${path}.talks: a talks rule needs the talkCheckin feature, which is off for this event`)
    return raw.of === 'all' ? { type: 'talks', all: true, n: raw.talks } : { type: 'talks', all: false, n: raw.talks }
  }
  const list = raw[kind]
  if (!Array.isArray(list) || !list.length) throw new Error(`${path}.${kind}: expected a non-empty array of rules, got ${JSON.stringify(list)}`)
  return { type: kind, rules: list.map((r, i) => parseRule(r, `${path}.${kind}[${i}]`, { modules })) }
}

// Talks a leaf asks for, given how many countable talks the agenda has.
const needed = (rule, totalTalks) => (rule.all ? totalTalks : rule.n)

/** Whether `facts` ({ door, talks, totalTalks }) satisfy a parsed rule. */
export function evaluate(rule, facts) {
  switch (rule.type) {
    case 'door': return Boolean(facts.door)
    // "Every talk" of an agenda with no talks is nobody's certificate.
    case 'talks': return rule.all ? facts.totalTalks > 0 && facts.talks >= facts.totalTalks : facts.talks >= rule.n
    case 'anyOf': return rule.rules.some((r) => evaluate(r, facts))
    default: return rule.rules.every((r) => evaluate(r, facts))
  }
}

function leaves(rule, type) {
  if (rule.type === type) return [rule]
  return (rule.rules || []).flatMap((r) => leaves(r, type))
}

/**
 * Why someone failed a rule, as a phrase the dry run can count:
 * 'no door check-in or talks' (only when the rule has a door part and a talks
 * part), 'no door check-in', '2 of 3 talks'.
 */
export function explain(rule, facts) {
  const hasDoor = leaves(rule, 'door').length > 0
  const misses = leaves(rule, 'talks')
    .map((r) => needed(r, facts.totalTalks))
    .filter((need) => facts.talks < need)
    .sort((x, y) => x - y)
  const talkReason = misses.length ? `${facts.talks} of ${misses[0]} talks` : null
  // The combined phrase only when the rule asked for both things.
  if (!facts.door && facts.talks === 0 && hasDoor && leaves(rule, 'talks').length) return 'no door check-in or talks'
  if (talkReason && facts.talks > 0) return talkReason
  if (hasDoor && !facts.door) return 'no door check-in'
  return talkReason || 'rule not met'
}

/**
 * The problems with one event's `certificates` block, as lines naming the path
 * (`events[0].certificates.kinds.participation.rule: …`). `modules` is the
 * event's resolved features.
 */
export function checkCertificates(event, modules, at) {
  const block = event?.certificates
  if (block === undefined) return []
  const errors = []
  const bad = (path, msg) => errors.push(`  ${at}.certificates${path}: ${msg}`)
  if (!isObj(block)) return [`  ${at}.certificates: expected { kinds, font? }, got ${JSON.stringify(block)}`]
  if (block.font !== undefined && (!isStr(block.font) || extname(block.font).toLowerCase() !== '.ttf')) bad('.font', `expected the path of a .ttf file, or omit it, got ${JSON.stringify(block.font)}`)
  if (!isObj(block.kinds) || !Object.keys(block.kinds).length) {
    bad('.kinds', `expected { ${KINDS.join(', ')} } with at least one, got ${JSON.stringify(block.kinds)}`)
    return errors
  }
  const needs = { volunteer: 'crew', speaker: 'speakers' }
  for (const [kind, k] of Object.entries(block.kinds)) {
    const p = `.kinds.${kind}`
    if (!KINDS.includes(kind)) { bad(p, `expected one of ${KINDS.join(' | ')}`); continue }
    if (!isObj(k)) { bad(p, `expected a certificate definition, got ${JSON.stringify(k)}`); continue }
    if (needs[kind] && !modules[needs[kind]]) bad(p, `a ${kind} certificate needs the ${needs[kind]} feature, which is off for this event`)
    if (kind === 'participation') {
      try {
        parseRule(k.rule, `${at}.certificates${p}.rule`, { modules })
      } catch (err) {
        errors.push(`  ${err.message}`)
      }
    } else if (k.rule !== undefined) {
      bad(`${p}.rule`, `a ${kind} certificate takes no rule: every confirmed ${kind} is eligible`)
    }
    if (!isStr(k.title)) bad(`${p}.title`, `expected the heading printed on the certificate, got ${JSON.stringify(k.title)}`)
    if (!isStr(k.wording)) bad(`${p}.wording`, `expected the sentence printed under the name ({{name}}, {{event_title}}, {{date}}, {{talks}}), got ${JSON.stringify(k.wording)}`)
    if (!Array.isArray(k.signatories) || !k.signatories.length) bad(`${p}.signatories`, `expected an array of { name, role, signature? }, got ${JSON.stringify(k.signatories)}`)
    else {
      k.signatories.forEach((s, i) => {
        if (!isStr(s?.name)) bad(`${p}.signatories[${i}].name`, `expected a name, got ${JSON.stringify(s?.name)}`)
        if (!isStr(s?.role)) bad(`${p}.signatories[${i}].role`, `expected a role, got ${JSON.stringify(s?.role)}`)
        if (s?.signature !== undefined && !(isStr(s.signature) && IMAGE.includes(extname(s.signature).toLowerCase()))) bad(`${p}.signatories[${i}].signature`, `expected a PNG or JPEG path, or omit it, got ${JSON.stringify(s.signature)}`)
      })
    }
    if (k.background !== undefined && !(isStr(k.background) && IMAGE.includes(extname(k.background).toLowerCase()))) bad(`${p}.background`, `expected a PNG or JPEG path, or omit it, got ${JSON.stringify(k.background)}`)
  }
  return errors
}
