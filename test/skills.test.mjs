// The skills and AGENTS.md tell an agent which commands to run. This test keeps
// them honest: every `community-agent <command> --flag` they mention must exist
// in the CLI, every `npm run <script>` in package.json, and `--send` may only
// appear after a `--test` line, so a skill cannot teach an agent to send blind.
//
// Parsing rule (controller ruling P4): in `community-agent <w1> [<w2>] ...` a
// two-word key in COMMANDS wins, else the one-word key. Flags are checked
// against that command's own USAGE, or the top-level USAGE where it has none.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { COMMAND_NAMES, USAGE as TOP_USAGE } from '../lib/cli/index.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const SKILLS = ['community-setup', 'import-attendees', 'send-email', 'run-the-day', 'close-out']

// Command key -> the module that owns its USAGE. Commands with no module
// (setup, mail:test, key:check) use the top-level USAGE.
const MODULE = {
  init: 'init', 'event add': 'event-add', import: 'import', agenda: 'agenda',
  'crew add': 'crew', 'crew list': 'crew', 'crew revoke': 'crew', 'people import': 'people',
  missed: 'missed', posters: 'posters', send: 'send', certificates: 'certificates',
  status: 'status', report: 'report',
}
const usages = {}
for (const key of COMMAND_NAMES) {
  usages[key] = MODULE[key] ? (await import(`../lib/cli/${MODULE[key]}.js`)).USAGE : TOP_USAGE
}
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
export function check(text, name = 'text') {
  const problems = []
  let seenTest = false
  for (const span of mentions(text)) {
    const npm = span.match(/^npm run ([\w:-]+)/)
    if (npm) {
      if (!scripts[npm[1]]) problems.push(`${name}: npm run ${npm[1]} is not a package.json script`)
      continue
    }
    const m = span.match(/^(?:npx )?community-agent\s*(.*)$/)
    if (!m) continue
    const words = m[1].split(/\s+/).filter(Boolean)
    if (!words.length || words[0].startsWith('<') || words[0].startsWith('-')) continue
    const two = words[1] && !words[1].startsWith('-') && COMMAND_NAMES.includes(`${words[0]} ${words[1]}`)
    const key = two ? `${words[0]} ${words[1]}` : words[0]
    if (!COMMAND_NAMES.includes(key)) { problems.push(`${name}: "${span}" names the unknown command "${key}"`); continue }
    // --help is handled by the router for every command
    for (const f of flagsIn(m[1]).filter((x) => x !== '--help')) {
      if (!flagsIn(usages[key]).includes(f)) problems.push(`${name}: "${span}" uses ${f}, which "${key}" does not have`)
    }
    if (/--test(?![\w-])/.test(span)) seenTest = true
    if (/--send(?![\w-])/.test(span) && !seenTest) problems.push(`${name}: "${span}" names --send before any --test line`)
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
  assert.match(check('`community-agent send --event x --template t --to registered --send --confirm 3`')[0], /before any --test/)
  assert.equal(check('`community-agent send --test a@example.org`\n`community-agent send --send --confirm 3`').length, 0)
})

test('each skill has frontmatter and states the operator rules', () => {
  for (const s of SKILLS) {
    const t = skillText(s)
    const fm = t.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/)
    assert.ok(fm, `${s}: frontmatter name and description`)
    assert.equal(fm[1], s)
    assert.match(t, /Never `--send` without/i, `${s}: send rule`)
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
