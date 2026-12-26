// The day page's URL: a pass link, a poster scanned with the phone's camera, or both.
import test from 'node:test'
import assert from 'node:assert/strict'
import { entryFromUrl } from '../src/lib/dayEntry.js'

const CODE = 'CA1.devfest.main.in.abc123'
const saved = { r: 'reg-1', s: 'sig-1' }

test('a poster link uses the pass saved on this phone and asks to strip ?h=', () => {
  const e = entryFromUrl(`https://x.example.org/day?h=${CODE}`, saved)
  assert.deepEqual(e, { pass: saved, hallCode: CODE, strip: true, needsPass: false })
})

test('a poster link with no saved pass needs the pass link first', () => {
  const e = entryFromUrl(`https://x.example.org/day?h=${CODE}`, null)
  assert.equal(e.pass, null)
  assert.equal(e.hallCode, CODE)
  assert.equal(e.needsPass, true)
})

test('a pass link wins over the saved pass and has nothing to strip', () => {
  const e = entryFromUrl('https://x.example.org/day?r=reg-2&s=sig-2', saved)
  assert.deepEqual(e, { pass: { r: 'reg-2', s: 'sig-2' }, hallCode: null, strip: false, needsPass: false })
})

test('a malformed hall code is stripped but never scanned', () => {
  const e = entryFromUrl('https://x.example.org/day?h=nonsense', saved)
  assert.equal(e.hallCode, null)
  assert.equal(e.strip, true)
})

test('a bare /day with nothing saved has no pass', () => {
  const e = entryFromUrl('https://x.example.org/day', null)
  assert.deepEqual(e, { pass: null, hallCode: null, strip: false, needsPass: false })
})
