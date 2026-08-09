import { test } from 'node:test'
import assert from 'node:assert/strict'
import { render } from '../lib/mail/render.js'

test('substitutes dotted paths', () => {
  assert.equal(render('Hi {{ team.name }}', { team: { name: 'Zed' } }), 'Hi Zed')
})

test('throws rather than leaving a blank where a value should be', () => {
  // A blank reads as a broken mail merge and gets ignored — worst in exactly
  // the mails that matter most.
  assert.throws(() => render('Hi {{ team.name }}', { team: {} }), /no value for: team\.name/)
})

test('reports every missing path, not just the first', () => {
  try { render('{{ a }} {{ b }}', {}); assert.fail() }
  catch (e) { assert.match(e.message, /a, b/) }
})
