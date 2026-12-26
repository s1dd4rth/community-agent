import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'
process.env.BADGE_SECRET = 'feedback-test-secret-at-least-16'
// The EXAMPLE config, never the operator's own: community.config.js is
// gitignored, so a suite that reads it goes red on a fresh clone — which
// teaches a new contributor that red is normal. ||= so a developer or CI
// can still point this somewhere else.
process.env.COMMUNITY_CONFIG ||= 'community.config.example.js'
const { linkFor, checkLink, submit, summary } = await import('../lib/feedback.js')
const { signScoped } = await import('../lib/badges.js')

test('a link authenticates without a login and cannot be forged', () => {
  const url = new URL(linkFor('https://x.org', 'T4G-0001'))
  assert.equal(checkLink(url.searchParams.get('c'), url.searchParams.get('s')), true)
  assert.equal(checkLink('T4G-0002', url.searchParams.get('s')), false)
})

test('a pass link is signed for feedback and for nothing else', () => {
  const url = new URL(linkFor('https://x.org', 'reg:41'))
  assert.equal(url.searchParams.get('k'), 'reg:41')
  assert.equal(url.searchParams.get('s'), signScoped('feedback', 'reg:41'))
  assert.equal(checkLink('reg:41', url.searchParams.get('s')), true)
  assert.equal(checkLink('reg:42', url.searchParams.get('s')), false, 'a neighbouring pass cannot ride on it')
  assert.equal(checkLink('reg:41', signScoped('badge', 'reg:41')), false, 'another scope is not accepted')
})

test('one bad field does not throw away the good answers', async () => {
  // Refusing the whole submission because one rating is odd loses the four
  // that were fine, and the person does not come back to redo it.
  let saved = null
  _setDbForTests((s, ...v) => { saved = v; return Promise.resolve([]) })
  await submit('T4G-0001', {
    ratings: { wifi: 4, food: 99, venue: 'good', mentors: 5, nonsense: 3 },
    answers: { useful: '  mentors  ', notAQuestion: 'x' },
    eventSlug: 'build-for-good-27',
  })
  assert.equal(saved[0], 'build-for-good-27')
  const ratings = JSON.parse(saved[3])
  assert.deepEqual(ratings, { wifi: 4, mentors: 5 })
  assert.deepEqual(JSON.parse(saved[4]), { useful: 'mentors' })
  _resetForTests()
})

test('the summary reports the response rate, not just the average', async () => {
  // An average over eleven per cent of the room is an anecdote wearing a
  // number's clothes, and this is exactly where that gets quoted for a year.
  _setDbForTests((strings) => {
    const text = strings.join('?')
    if (text.includes('from feedback')) {
      return Promise.resolve([
        { role: 'participant', ratings: { wifi: 1 }, answers: { friction: 'wifi died' }, subject_key: 'reg:1', email: 'a0@example.org', door: true },
        { role: 'participant', ratings: { wifi: 5 }, answers: {}, subject_key: 'reg:2', email: 'a1@example.org', door: true },
      ])
    }
    // The invited addresses: 372 of them, the two responders among them.
    if (text.includes('from mail_sends')) return Promise.resolve(Array.from({ length: 372 }, (_, i) => ({ k: `a${i}@example.org` })))
    return Promise.resolve([{ n: 300 }])
  })
  const s = await summary({ eventSlug: 'build-for-good-27' })
  assert.equal(s.responses, 2)
  assert.equal(s.invited, 372)
  assert.equal(s.responseRate, 0.5)
  const wifi = s.ratings.find((r) => r.id === 'wifi')
  assert.equal(wifi.mean, 3)
  // A 3.0 made of 1s and 5s is a different event from a 3.0 made of 3s.
  assert.deepEqual(wifi.spread, [1, 0, 0, 0, 1])
  assert.equal(s.open.find((o) => o.id === 'friction').responses.length, 1)
  _resetForTests()
})
