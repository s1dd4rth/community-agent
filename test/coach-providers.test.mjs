import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assemble, printable, parseResult, VERDICTS, RESPONSE_SCHEMA } from '../lib/coach/prompt.js'
import * as gemini from '../lib/coach/providers/gemini.js'
import * as echo from '../lib/coach/providers/echo.js'
import * as adk from '../lib/coach/providers/adk.js'
import { askWith, PROVIDERS } from '../lib/coach/providers/index.js'

const RUBRIC = {
  dimensions: [
    { id: 'impact', label: 'Problem & real-world impact', weight: 0.6, anchors: { 1: 'Generic problem.', 5: 'Sharp problem.' } },
    { id: 'progress', label: 'Working progress', weight: 0.4 },
  ],
}

const INPUT = {
  team: { code: 'TEAM-001', name: 'Nexora' },
  proposal: { problem: 'Farmers lose crops', solution: 'An app', evidence: '' },
  rubric: RUBRIC,
  iteration: 1,
}

const reply = (status, body, hdrs = {}) => ({
  status,
  ok: status < 400,
  headers: { get: (k) => hdrs[k.toLowerCase()] ?? null },
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
})

const ok = (obj) => reply(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(obj) }] } }] })
const GOOD = { verdict: 'needs_work', feedback: 'Name the decision you are helping a farmer make.' }

// ── the prompt ───────────────────────────────────────────────────────────────

test('the prompt carries the rubric labels and the proposal', () => {
  const { user } = assemble(INPUT)
  assert.match(user, /Problem & real-world impact/)
  assert.match(user, /Farmers lose crops/)
  assert.match(user, /TEAM-001/)
})

test('a blank field is shown as blank, not dropped', () => {
  // The proposal with nothing in `evidence` is the case worth catching, and a
  // missing line in the prompt looks identical to a field that was never asked
  // for. One team was returned needs_work repeatedly because their problem
  // statement was empty and the review could not say so.
  const { user } = assemble(INPUT)
  assert.match(user, /Evidence it matters:\n\(left blank\)/)
})

test('no weights reach the model', () => {
  // Weights are arithmetic, and the model is writing to a team. Anchors yes,
  // numbers no.
  const { user } = assemble(INPUT)
  assert.doesNotMatch(user, /0\.6|0\.4|weight/i)
})

test('the standing instruction forbids scores in what a team reads', () => {
  const { system } = assemble(INPUT)
  assert.match(system, /Never mention scores/)
  assert.match(system, /ONLY against the rubric/)
})

test('a revision asks for what improved and is told not to repeat itself', () => {
  const { user } = assemble({ ...INPUT, iteration: 3 })
  assert.match(user, /revision 3/)
  assert.match(user, /not repeat a point they have already acted on/)
  assert.doesNotMatch(assemble(INPUT).user, /revision/)
})

test('printable returns the whole thing, so it can be read before it is trusted', () => {
  const text = printable(INPUT)
  assert.match(text, /Never mention scores/)
  assert.match(text, /Farmers lose crops/)
})

// ── the result contract ──────────────────────────────────────────────────────

test('a verdict outside the vocabulary is an error, not a value', () => {
  // The failure this prevents: an unrecognised verdict is stored raw, a mail
  // template branches on it, matches neither arm, and the team is sent nothing.
  for (const bad of ['good', '3/5', 'STRONG_ACCEPT', 'approved', '', null, undefined]) {
    assert.throws(() => parseResult({ verdict: bad, feedback: 'x' }), /expected one of/)
  }
  for (const good of VERDICTS) {
    assert.equal(parseResult({ verdict: good, feedback: 'x' }).verdict, good)
  }
})

test('case and whitespace are normalised, because what is stored is canonical', () => {
  // Strict about the SET, tolerant about presentation. "Strong" unmistakably
  // means strong, and normalising it means the value written to the reviews
  // table is still one of exactly two strings — which is the property the rest
  // of the platform depends on.
  assert.equal(parseResult({ verdict: 'Strong', feedback: 'x' }).verdict, 'strong')
  assert.equal(parseResult({ verdict: ' NEEDS_WORK ', feedback: 'x' }).verdict, 'needs_work')
})

test('a verdict with no feedback is an error', () => {
  assert.throws(() => parseResult({ verdict: 'needs_work', feedback: '  ' }), /no feedback/)
})

test('prose instead of JSON names what arrived', () => {
  assert.throws(() => parseResult('I think this proposal is quite good!'), /expected JSON/)
})

test('the response schema pins the verdict enum to the vocabulary', () => {
  // Two places could drift: the schema the model is constrained by, and the
  // check applied to what it returns. They must be the same list.
  assert.deepEqual(RESPONSE_SCHEMA.properties.verdict.enum, VERDICTS)
})

// ── gemini over plain fetch ──────────────────────────────────────────────────

test('a review is one call and returns the parsed verdict', async () => {
  let url = null
  let sent = null
  const fetchImpl = async (u, init) => { url = u; sent = JSON.parse(init.body); return ok(GOOD) }
  const out = await gemini.ask(INPUT, { apiKey: 'k', fetchImpl })
  assert.deepEqual(out, GOOD)
  assert.match(url, /gemini-3\.6-flash:generateContent/)
  assert.equal(sent.generationConfig.responseMimeType, 'application/json')
  assert.deepEqual(sent.generationConfig.responseSchema, RESPONSE_SCHEMA)
})

test('a missing key says where to get one instead of failing at the socket', async () => {
  await assert.rejects(() => gemini.ask(INPUT, { apiKey: '', fetchImpl: async () => ok(GOOD) }), /GEMINI_API_KEY/)
})

test('a daily quota stops at once — retrying is what extends it', async () => {
  let calls = 0
  const fetchImpl = async () => { calls++; return reply(429, 'Quota exceeded. Retry after 2126-08-10T09:24:05.798Z') }
  await assert.rejects(
    () => gemini.ask(INPUT, { apiKey: 'k', fetchImpl, sleep: async () => {} }),
    (e) => e.name === 'RateLimited' && e.scope === 'quota' && /Nothing further was sent/.test(e.message),
  )
  assert.equal(calls, 1)
})

test('a burst is waited out and the review then succeeds', async () => {
  let calls = 0
  const fetchImpl = async () => (++calls === 1 ? reply(429, 'too many requests', { 'retry-after': '1' }) : ok(GOOD))
  assert.deepEqual(await gemini.ask(INPUT, { apiKey: 'k', fetchImpl, sleep: async () => {} }), GOOD)
  assert.equal(calls, 2)
})

test('a 200 carrying no candidates is a failure, not a review', async () => {
  // The shape that produced "9 sent" when nothing had been sent: a success
  // status with nothing in it, believed because the status was 200.
  await assert.rejects(() => gemini.ask(INPUT, { apiKey: 'k', fetchImpl: async () => reply(200, {}) }), /no candidates/)
})

test('a blocked prompt says it was blocked and why', async () => {
  const fetchImpl = async () => reply(200, { promptFeedback: { blockReason: 'SAFETY' } })
  await assert.rejects(() => gemini.ask(INPUT, { apiKey: 'k', fetchImpl }), /refused the prompt \(SAFETY\)/)
})

test('a response truncated mid-JSON is reported as truncated', async () => {
  const fetchImpl = async () => reply(200, { candidates: [{ finishReason: 'RECITATION', content: { parts: [{ text: '{"verd' }] } }] })
  await assert.rejects(() => gemini.ask(INPUT, { apiKey: 'k', fetchImpl }), /stopped early \(RECITATION\)/)
})

// ── echo ─────────────────────────────────────────────────────────────────────

test('echo returns no verdict and says so in the feedback', async () => {
  // A placeholder that looked like a review would eventually be mailed to a
  // team. It has to be unusable on purpose.
  const out = await echo.ask(INPUT)
  assert.equal(out.verdict, null)
  assert.match(out.feedback, /must not be sent to anybody/)
  assert.ok(!VERDICTS.includes(out.verdict))
})

// ── adk ──────────────────────────────────────────────────────────────────────

const fakeAdk = ({ events = [], state = {} } = {}) => {
  let built = null
  return {
    module: {
      LlmAgent: class { constructor(cfg) { built = cfg } },
      InMemoryRunner: class {
        constructor(cfg) { this.cfg = cfg }
        sessionService = {
          createSession: async () => ({ id: 'sess-1', state }),
          getSession: async () => ({ id: 'sess-1', state }),
        }
        async *runAsync() { yield* events }
      },
    },
    agent: () => built,
  }
}

test('adk constrains the agent with the same schema the gemini path uses', async () => {
  const fake = fakeAdk({ state: { review: JSON.stringify(GOOD) } })
  await adk.ask(INPUT, { adk: fake.module })
  assert.deepEqual(fake.agent().outputSchema, RESPONSE_SCHEMA)
  assert.equal(fake.agent().outputKey, 'review')
  assert.equal(fake.agent().disallowTransferToParent, true, 'set explicitly, so the sweep log stays quiet')
})

test('adk reads the result from session state when it is there', async () => {
  const fake = fakeAdk({ state: { review: JSON.stringify(GOOD) } })
  assert.deepEqual(await adk.ask(INPUT, { adk: fake.module }), GOOD)
})

test('adk falls back to the event text when state is empty', async () => {
  // Which of the two routes carries the result is the part the docs do not
  // settle, so both are read. Betting on one would return nothing on the other.
  const fake = fakeAdk({ events: [{ content: { parts: [{ text: JSON.stringify(GOOD) }] } }] })
  assert.deepEqual(await adk.ask(INPUT, { adk: fake.module }), GOOD)
})

test('adk ignores streaming fragments so text is not doubled', async () => {
  const fake = fakeAdk({
    events: [
      { partial: true, content: { parts: [{ text: '{"verdict":"str' }] } },
      { content: { parts: [{ text: JSON.stringify(GOOD) }] } },
    ],
  })
  assert.deepEqual(await adk.ask(INPUT, { adk: fake.module }), GOOD)
})

test('adk producing nothing at all is an error, not an empty review', async () => {
  await assert.rejects(() => adk.ask(INPUT, { adk: fakeAdk().module }), /produced no output/)
})

test('a missing @google/adk says what to install and offers the alternative', async () => {
  // Injected rather than uninstalled: the rest of this file must pass on a
  // clone that has never installed ADK, so nothing here may depend on whether
  // it happens to be present.
  const importer = async () => { throw new Error("Cannot find package '@google/adk'") }
  await assert.rejects(
    () => adk.ask(INPUT, { importer }),
    (e) => /npm install @google\/adk/.test(e.message) && /coach\.provider to "gemini"/.test(e.message),
  )
})

// ── the resolver ─────────────────────────────────────────────────────────────

test('every advertised provider actually loads and exposes ask', async () => {
  for (const p of PROVIDERS) assert.equal(typeof (await askWith(p)), 'function', p)
})

test('an unknown provider names the ones that exist', async () => {
  await assert.rejects(() => askWith('gpt'), /Expected one of echo \| gemini \| adk/)
})

test('the resolver hands options through to the provider', async () => {
  const fetchImpl = async () => ok(GOOD)
  const ask = await askWith('gemini', { apiKey: 'k', fetchImpl })
  assert.deepEqual(await ask(INPUT), GOOD)
})
