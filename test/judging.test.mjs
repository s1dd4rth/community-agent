// Judging. Every case here is something that happened.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'
const { awards, capacity, validateCard, weightedTotal, submitScore, newJudgeCode } =
  await import('../lib/judging.js')

const DIMS = [
  { id: 'impact', label: 'Impact', weight: 0.3 },
  { id: 'progress', label: 'Progress', weight: 0.25 },
  { id: 'technical', label: 'Technical', weight: 0.2 },
  { id: 'deployability', label: 'Deployability', weight: 0.15 },
  { id: 'collaboration', label: 'Collaboration', weight: 0.1 },
]
const CATS = [
  { id: 'framing', label: 'Best Problem Framing', dimension: 'impact' },
  { id: 'ai', label: 'Best Use of AI', dimension: 'technical' },
  { id: 'deployable', label: 'Most Deployable', dimension: 'deployability' },
]
const team = (code, dims, extra = {}) => ({
  team_code: code, team_name: code, track: 'health',
  dimensions: dims, score: weightedTotal(dims, DIMS), judges: 2, singleJudge: false, ...extra,
})

test('a card must score every dimension, as a whole number 1–5', () => {
  assert.match(validateCard({ impact: 5 }, DIMS).error, /missing score for "Progress"/)
  assert.match(validateCard({ ...all(3), impact: 6 }, DIMS).error, /1 to 5/)
  assert.match(validateCard({ ...all(3), impact: 2.5 }, DIMS).error, /whole number/)
  assert.deepEqual(validateCard(all(4), DIMS).values, all(4))
})
function all(n) { return Object.fromEntries(DIMS.map((d) => [d.id, n])) }

test('one team topping every dimension does not take every award', () => {
  // The real case: a single judge gave one team straight fives, and the old
  // code would have handed them all three categories in their track.
  const res = awards([
    team('PERFECT', all(5), { singleJudge: true, judges: 1 }),
    team('SECOND', { impact: 4, progress: 4, technical: 5, deployability: 3, collaboration: 4 }),
    team('THIRD', { impact: 3, progress: 3, technical: 3, deployability: 5, collaboration: 3 }),
  ], CATS)
  const winners = res[0].winners.map((w) => w.team_code)
  assert.equal(new Set(winners).size, 3, 'three distinct teams')
  assert.equal(res[0].winners.find((w) => w.category === 'ai').team_code, 'SECOND')
  assert.equal(res[0].winners.find((w) => w.category === 'deployable').team_code, 'THIRD')
})

test('a winner carries whether it rests on one judge', () => {
  const res = awards([
    team('A', all(5), { singleJudge: true, judges: 1 }),
    team('B', all(4)), team('C', all(3)),
  ], CATS)
  assert.equal(res[0].winners[0].singleJudge, true)
  assert.equal(res[0].winners[0].judges, 1)
})

test('a track with fewer teams than categories is flagged, not fudged', () => {
  const res = awards([team('ONLY', all(4))], CATS)
  assert.equal(res[0].insufficient, true)
  assert.equal(res[0].winners.length, 0)
})

test('awards are decided inside a track, never across', () => {
  const res = awards([
    team('H1', all(5)), team('H2', all(4)), team('H3', all(3)),
    { ...team('C1', all(2)), track: 'cities' },
    { ...team('C2', all(1)), track: 'cities' },
    { ...team('C3', all(1)), track: 'cities' },
  ], CATS)
  const cities = res.find((r) => r.track === 'cities')
  assert.ok(cities.winners.every((w) => w.team_code.startsWith('C')),
    'a weak team in a small track still wins that track')
})

test('capacity refuses a panel that cannot demo', () => {
  // 111 teams, 7 judges, 120 minutes — the real numbers, discovered too late.
  const c = capacity({ teams: 111, judges: 7, windowMinutes: 120, judgesPerTeam: 2 })
  assert.equal(c.feasible, false)
  assert.equal(c.minutesPerTeam, 3.8)
  assert.match(c.advice, /drop to 1 judge|add \d+ more judges/)
  // One judge each is workable.
  assert.equal(capacity({ teams: 111, judges: 7, windowMinutes: 120, judgesPerTeam: 1 }).feasible, true)
})

test('a withdrawn team cannot be scored', async () => {
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from teams')) return Promise.resolve([{ id: 1, code: 'T', name: 'Gone', archived_at: '2026-08-08' }])
    return Promise.resolve([])
  })
  const r = await submitScore({ id: 1 }, { teamCode: 'T', round: 'expo', values: all(3), eventSlug: 'build-for-good-27' })
  assert.equal(r.ok, false)
  assert.equal(r.error, 'team_withdrawn')
  _resetForTests()
})

test('judge codes avoid characters that are misread aloud', () => {
  for (let i = 0; i < 200; i++) assert.doesNotMatch(newJudgeCode(), /[0O1IL]/)
})

test('a judge added without an email is warned about, not silently unreachable', async () => {
  const warnings = []
  const keep = console.warn
  console.warn = (m) => warnings.push(m)
  _setDbForTests(() => Promise.resolve([{ id: 1, token: 'X', name: 'A', email: null, panel: null }]))
  const { addJudge } = await import('../lib/judging.js')
  await addJudge('Nameless', { eventSlug: 'build-for-good-27' })
  console.warn = keep
  _resetForTests()
  assert.match(warnings[0], /will not be able to reach them after the event/)
})
