// The skills and AGENTS.md tell an agent which commands to run. This test keeps
// them honest: every `community-agent <command> --flag` they mention must exist
// in the CLI, every `npm run <script>` in package.json, and `--send` may only
// appear after a `--test` line, so a skill cannot teach an agent to send blind.
//
// Parsing rule (controller ruling P4): in `community-agent <w1> [<w2>] ...` a
// two-word key in COMMANDS wins, else the one-word key. Flags are checked
// against that command's entry in COMMAND_USAGE (scripts state their own flags there).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { COMMAND_NAMES, COMMAND_USAGE } from '../lib/cli/index.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const SKILLS = ['community-setup', 'import-attendees', 'send-email', 'run-the-day', 'close-out']
const FIRST_WORDS = new Set(COMMAND_NAMES.map((k) => k.split(' ')[0]))
const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts

const flagsIn = (text) => [...text.matchAll(/--[a-z][a-z-]*/g)].map((m) => m[0])

// Every command mention in a text: inline `code` spans and fenced lines that
// start with [npx] community-agent or npm run. Prose is never parsed.
export function mentions(text) {
  const spans = []
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue }
    if (fenced) spans.push(line.trim().replace(/^\$\s*/, ''))
    else for (const m of line.matchAll(/`([^`]+)`/g)) spans.push(m[1].trim())
  }
  return spans
}

// Returns a list of problems for one text; empty means every mention is real.
// A `--test` only unlocks a later `--send` of the same command (and, for send,
// the same template; for certificates, the same kind).
export function check(text, name = 'text') {
  const problems = []
  const tested = new Set()
  for (const span of mentions(text)) {
    const npm = span.match(/^npm run ([\w:-]+)/)
    if (npm) {
      if (!scripts[npm[1]]) problems.push(`${name}: npm run ${npm[1]} is not a package.json script`)
      continue
    }
    const m = span.match(/^(?:npx )?community-agent\s*(.*)$/)
    if (!m) {
      const first = span.split(/\s+/)[0]
      if (first.startsWith('--') || FIRST_WORDS.has(first)) problems.push(`${name}: "${span}" starts with a bare command or flag, write the full command`)
      continue
    }
    const words = m[1].split(/\s+/).filter(Boolean)
    if (!words.length || words[0].startsWith('<') || words[0].startsWith('-')) continue
    const two = words[1] && !words[1].startsWith('-') && COMMAND_NAMES.includes(`${words[0]} ${words[1]}`)
    const key = two ? `${words[0]} ${words[1]}` : words[0]
    const prefixOnly = !COMMAND_NAMES.includes(key) && COMMAND_NAMES.some((k) => k.startsWith(`${key} `)) && words.includes('--help')
    if (prefixOnly) continue
    if (!COMMAND_NAMES.includes(key)) { problems.push(`${name}: "${span}" names the unknown command "${key}"`); continue }
    for (const f of flagsIn(m[1]).filter((x) => x !== '--help')) { // --help is handled by the router for every command
      if (!flagsIn(COMMAND_USAGE[key]).includes(f)) problems.push(`${name}: "${span}" uses ${f}, which "${key}" does not have`)
    }
    const arg = (flag) => (words[words.indexOf(flag) + 1] || '')
    const id = `${key}|${arg('--template') || arg('--kind')}`
    if (/--test(?![\w-])/.test(span)) tested.add(id)
    if (/--send(?![\w-])/.test(span) && !tested.has(id)) problems.push(`${name}: "${span}" names --send before a --test for the same command`)
  }
  return problems
}

const skillText = (s) => readFileSync(join(root, '.claude', 'skills', s, 'SKILL.md'), 'utf8')

test('every command and flag a skill mentions exists', () => {
  const dirs = readdirSync(join(root, '.claude', 'skills')).filter((d) => existsSync(join(root, '.claude', 'skills', d, 'SKILL.md')))
  assert.deepEqual(dirs.sort(), [...SKILLS].sort())
  const problems = [...dirs.map((d) => check(skillText(d), `${d}/SKILL.md`)), check(readFileSync(join(root, 'AGENTS.md'), 'utf8'), 'AGENTS.md')].flat()
  assert.deepEqual(problems, [])
})

test('the checker catches a wrong flag, a wrong command, a wrong script and a blind --send', () => {
  assert.equal(check('`community-agent send --event x --template t --to registered --test a@example.org`').length, 0)
  assert.match(check('`community-agent send --event x --colour red`')[0], /--colour/)
  assert.match(check('`community-agent sendd --event x`')[0], /unknown command "sendd"/)
  assert.match(check('`community-agent crew add --event x --nope`')[0], /--nope.*"crew add"/)
  assert.match(check('```\ncommunity-agent agenda import --event x --from csv --bogus\n```')[0], /--bogus/)
  assert.match(check('`npm run nonsense`')[0], /not a package.json script/)
  assert.match(check('`community-agent send --event x --template t --to registered --send --confirm <N>`')[0], /before a --test/)
  const sendTest = '`community-agent send --event x --template t --to registered --test a@example.org`'
  assert.equal(check(`${sendTest}\n\`community-agent send --event x --template t --to registered --send --confirm <N>\``).length, 0)
  // a --test for another command or template does not unlock this --send
  assert.match(check('`community-agent certificates --event x --kind participation --test a@example.org`\n`community-agent send --event x --template t --to registered --send --confirm <N>`')[0], /before a --test/)
  assert.match(check(`${sendTest}\n\`community-agent send --event x --template other --to registered --send --confirm <N>\``)[0], /before a --test/)
  assert.match(check('`--commit` on a yes')[0], /write the full command/)
  assert.match(check('| `status [--event <slug>]` | Per-event figures. |')[0], /write the full command/)
  assert.match(check('`community-agent setup --commit`')[0], /--commit.*"setup"/)
  assert.match(check('`community-agent key:check --event x`')[0], /--event/)
  assert.equal(check('`community-agent crew --help`').length, 0)
})

// README.md: only spans that START with `community-agent`, `npx community-agent` or `npm run` are
// checked. The README also uses bare spans for config keys and flags in prose, which the
// full-command rule would reject, so those are left alone.
test('every command and flag the README writes in full exists', () => {
  const text = readFileSync(join(root, 'README.md'), 'utf8')
  const only = mentions(text).filter((sp) => /^(npx )?community-agent(\s|$)|^npm run /.test(sp))
  assert.ok(only.length > 0)
  assert.deepEqual(check(only.map((sp) => `\`${sp}\``).join('\n'), 'README.md'), [])
})

test('the usage map covers exactly the commands', () => {
  assert.deepEqual(Object.keys(COMMAND_USAGE).sort(), [...COMMAND_NAMES].sort())
})

test('each skill has frontmatter and states the operator rules', () => {
  for (const s of SKILLS) {
    const t = skillText(s)
    const fm = t.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/)
    assert.ok(fm, `${s}: frontmatter name and description`)
    assert.equal(fm[1], s)
    assert.match(t, /Never run a real send without/i, `${s}: send rule`)
    assert.match(t, /Never paste attendee names or addresses/i, `${s}: privacy rule`)
    assert.match(t, /denominator/i, `${s}: denominators`)
    assert.match(t, /only what the command printed/i, `${s}: report rule`)
    assert.match(t, /WhatsApp or SMS/, `${s}: no WhatsApp or SMS`)
    assert.match(t, /passwords or payment/i, `${s}: no passwords`)
  }
  assert.match(skillText('send-email'), /own address/i)
})

test('AGENTS.md covers conference day, certificates, report and the skills', () => {
  const t = readFileSync(join(root, 'AGENTS.md'), 'utf8')
  for (const s of SKILLS) assert.ok(t.includes(`.claude/skills/${s}`), `AGENTS.md lists ${s}`)
  assert.match(t, /community-agent certificates/)
  assert.match(t, /community-agent report/)
})
