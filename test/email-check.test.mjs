import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkEmail } from '../lib/email-check.js'

test('name@gmail.con suggests name@gmail.com', () => {
  assert.deepEqual(checkEmail('name@gmail.con'), { ok: false, reason: 'typo', suggestion: 'name@gmail.com' })
})

test('a valid address passes untouched', () => {
  for (const a of ['asha@example.org', 'a.b+c@gmail.com', 'x@college.co.in', 'x@example.co', 'x@shop.om']) {
    assert.deepEqual(checkEmail(a), { ok: true }, a)
  }
})

test('TLD typos are fixed on the ending only, and the local part is kept exactly', () => {
  assert.equal(checkEmail('Name.X@Example.cmo').suggestion, 'Name.X@example.com')
  assert.equal(checkEmail('n@example.comm').suggestion, 'n@example.com')
  assert.equal(checkEmail('n@x.co.in.').suggestion, 'n@x.co.in')
  assert.equal(checkEmail('n@gmail.om').suggestion, 'n@gmail.com')
  assert.equal(checkEmail('n@yahoo.om').suggestion, 'n@yahoo.com')
  assert.equal(checkEmail('n@conference.org').ok, true, 'letters inside a domain are not a typo')
})

test('well-known provider misspellings are suggested', () => {
  const cases = {
    'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com',
    'gnail.com': 'gmail.com', 'gmail.co': 'gmail.com', 'yahooo.com': 'yahoo.com',
    'yaho.com': 'yahoo.com', 'hotmial.com': 'hotmail.com', 'outlok.com': 'outlook.com',
  }
  for (const [bad, good] of Object.entries(cases)) {
    assert.equal(checkEmail(`a@${bad}`).suggestion, `a@${good}`, bad)
  }
  assert.equal(checkEmail('a@GMIAL.COM').suggestion, 'a@gmail.com', 'case-insensitive')
})

test('malformed addresses are a syntax problem, not a typo', () => {
  for (const a of ['', 'nobody', 'a@', '@b.com', 'a b@c.com', 'a@b']) {
    assert.deepEqual(checkEmail(a), { ok: false, reason: 'syntax' }, JSON.stringify(a))
  }
})
