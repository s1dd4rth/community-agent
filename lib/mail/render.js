// Templates, kept out of the handlers.
//
// Its predecessor assembled every email by pushing strings into an array inside
// the function that sent it. That was fine for one event and is unworkable for
// a platform: copy cannot be changed without editing logic, nothing can be
// translated, and no two mails share a signature.
//
// Deliberately not a template engine. {{ dotted.paths }} and nothing else — no
// loops, no conditionals, no partials. A template language in a config file
// becomes a program nobody can debug, and every escape hatch invites logic to
// migrate into the copy.
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const get = (obj, path) =>
  path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)

export function render(template, vars) {
  const missing = []
  const out = template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path) => {
    const v = get(vars, path)
    if (v === undefined || v === null) { missing.push(path); return '' }
    return String(v)
  })
  // A blank where a name should be reads as a broken mail merge and gets
  // ignored — which is worst in exactly the mails that matter most.
  if (missing.length) {
    throw new Error(`template has no value for: ${[...new Set(missing)].join(', ')}`)
  }
  return out
}

export function loadTemplate(name, dir = process.env.TEMPLATE_DIR || 'templates') {
  const path = resolve(process.cwd(), dir, `${name}.txt`)
  if (!existsSync(path)) throw new Error(`No template at ${path}`)
  const raw = readFileSync(path, 'utf8')
  // First line is the subject; the rest is the body. One file per message so
  // subject and body cannot drift apart.
  const nl = raw.indexOf('\n')
  return { subject: raw.slice(0, nl).replace(/^subject:\s*/i, '').trim(), body: raw.slice(nl + 1).trim() }
}

export function compose(name, vars, dir) {
  const t = loadTemplate(name, dir)
  return { subject: render(t.subject, vars), text: render(t.body, vars) }
}
