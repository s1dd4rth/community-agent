import { test } from 'node:test'
import assert from 'node:assert/strict'
import { _setDbForTests, _resetForTests } from '../lib/db.js'

const CONFIG = {
  milestones: [{ id: 'pre', title: 'Before', items: [
    { id: 'repo', text: 'Everyone can push' }, { id: 'user', text: 'Spoke to a real user' }] }],
  rubric: { dimensions: [
    { id: 'impact', label: 'Impact', weight: 0.5 }, { id: 'progress', label: 'Progress', weight: 0.5 }] },
}

const { parseMarkdown, summarise, renderMarkdown, board, marker } = await import('../lib/milestones.js')

test('a team can reword an item and it still counts', async () => {
  const md = `- [x] Everyone can push (we did this Friday!) <!--${marker('pre','repo')}-->
- [ ] talked to somebody <!--${marker('pre','user')}-->`
  const s = await summarise(parseMarkdown(md), { config: CONFIG })
  assert.equal(s.done, 1)
  assert.equal(s.total, 2)
})

test('reordered and reformatted files still parse', async () => {
  const md = `* [X]  Spoke to a real user   <!-- ${marker('pre','user')} -->\n\nnotes here\n\n*  [ ] push <!--${marker('pre','repo')}-->`
  const s = await summarise(parseMarkdown(md), { config: CONFIG })
  assert.equal(s.done, 1)
})

test('an unreadable repo is excluded from totals, never counted as zero', async () => {
  // The bug this prevents reported a 449-file repository as empty and nearly
  // told that team they had written nothing.
  const teams = [{ code: 'A' }, { code: 'B' }, { code: 'C' }]
  const read = async (t) => {
    if (t.code === 'A') return `- [x] x <!--${marker('pre','repo')}-->\n- [x] y <!--${marker('pre','user')}-->`
    if (t.code === 'B') return null                       // not seeded
    throw new Error('network died')                       // unreadable
  }
  const b = await board(teams, read, { config: CONFIG })
  assert.equal(b.counted, 1)
  assert.equal(b.unreadable, 1)
  assert.equal(b.notSeeded, 1)
  assert.equal(b.ticked, 2)
  assert.equal(b.possible, 2, 'the unreadable team contributes nothing to the denominator')
})

test('the rendered file carries an invisible marker per item', async () => {
  const md = await renderMarkdown({ name: 'Zed' }, { config: CONFIG })
  assert.match(md, /<!--m:pre-repo-->/)
  assert.match(md, /- \[ \] Everyone can push/)
})

// ── mentor notes ───────────────────────────────────────────────────────────
const mentors = await import('../lib/mentors.js')
const fakeConfig = async () => {
  const c = await import('../lib/config.js')
  c._resetForTests()
  process.env.COMMUNITY_CONFIG ||= 'community.config.example.js'
}

test('points-only is allowed — it used to silently do nothing', async () => {
  await fakeConfig()
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from teams')) return Promise.resolve([{ id: 1, code: 'T', name: 'Zed' }])
    return Promise.resolve([{ id: 9, at: 'now' }])
  })
  const cfg = (await import('../lib/config.js'))
  const full = Object.fromEntries((await cfg.loadConfig()).events.find((e) => e.slug === 'build-for-good-27').rubric.dimensions.map((d) => [d.id, 4]))
  const r = await mentors.save('T', { author: 'M', note: '', points: full, eventSlug: 'build-for-good-27' })
  assert.equal(r.ok, true)
  _resetForTests()
})

test('a partial rating is refused, not stored as a low score', async () => {
  await fakeConfig()
  _setDbForTests(() => Promise.resolve([]))
  const r = await mentors.save('T', { author: 'M', note: 'ok', points: { impact: 5 }, eventSlug: 'build-for-good-27' })
  assert.equal(r.ok, false)
  assert.match(r.error, /Set every dimension or none/)
  _resetForTests()
})

test('an empty note with no points is refused with a usable message', async () => {
  await fakeConfig()
  _setDbForTests(() => Promise.resolve([]))
  const r = await mentors.save('T', { author: 'M', note: '   ', eventSlug: 'build-for-good-27' })
  assert.equal(r.ok, false)
  assert.match(r.error, /write a note, or set all the points/)
  _resetForTests()
})

// ── coach ──────────────────────────────────────────────────────────────────
const coach = await import('../lib/coach/index.js')

test('only substantive changes re-open a review', () => {
  const a = { problem: 'p', solution: 's', notes: 'x' }
  assert.equal(coach.changedSubstantially(a, { ...a, notes: 'different' }), false, 'a typo elsewhere is not a new review')
  assert.equal(coach.changedSubstantially(a, { ...a, problem: 'new problem' }), true)
})

test('a team that errors stays due and is reported, never dropped silently', async () => {
  const rows = [{ team_id: 1, code: 'A', name: 'A', proposal_id: 1, fields: { problem: 'x' } }]
  let calls = 0
  _setDbForTests((s) => {
    const q = s.join('?').replace(/\s+/g, ' ')
    if (q.includes('from teams t')) return Promise.resolve(calls++ === 0 ? rows : rows)
    return Promise.resolve([{ id: 1, iteration: 1, at: 'now' }])
  })
  // The example hackathon with its coach switched on: the coach is off in the
  // example, and naming an event with it off is refused before any review.
  const cfg = await import('../lib/config.js')
  const { default: example } = await import('../community.config.example.js')
  const withCoach = structuredClone(example)
  const hack = withCoach.events.find((e) => e.slug === 'build-for-good-27')
  hack.modules = { ...hack.modules, coach: true }
  cfg._resetForTests()
  process.env.COMMUNITY_CONFIG_JSON = JSON.stringify(withCoach)
  try {
    const errors = []
    const res = await coach.sweep(async () => { throw new Error('model timeout') },
      { eventSlug: 'build-for-good-27', onError: (code, e) => errors.push([code, e.message]) })
    assert.equal(res.reviewed, 0)
    assert.equal(res.failed, 1)
    assert.deepEqual(errors[0], ['A', 'model timeout'])
    assert.ok(res.remaining >= 1, 'still due, so the next run picks it up')
  } finally {
    delete process.env.COMMUNITY_CONFIG_JSON
    cfg._resetForTests()
    _resetForTests()
  }
})
