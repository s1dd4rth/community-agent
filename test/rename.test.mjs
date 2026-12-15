import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

test('no old names remain in shipped code or tests', () => {
  let out = ''
  try {
    // Built at runtime so this file does not match its own search.
    const pattern = `${['HACKATHON', 'CONFIG'].join('_')}|${'hackathon' + '\\.config'}`
    out = execSync(`git grep -nE "${pattern}" -- . ":!docs/MIGRATION.md" ":!docs/superpowers"`, { encoding: 'utf8' }).trim()
  } catch (e) {
    if (e.status !== 1) throw e // git grep exits 1 on no match
  }
  assert.equal(out, '')
})

test('package is community-agent with a bin', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.name, 'community-agent')
  assert.equal(pkg.bin['community-agent'], 'bin/community-agent.mjs')
  assert.match(pkg.repository.url, /s1dd4rth\/community-agent/)
})

test('missing config names the new file and variable', async () => {
  const { readConfigModule } = await import('../lib/config.js')
  delete process.env.COMMUNITY_CONFIG_JSON
  await assert.rejects(readConfigModule('nope.config.js'), /community\.config\.example\.js.*COMMUNITY_CONFIG_JSON/s)
})
