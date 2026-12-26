// Google's Agent Development Kit, as an optional provider.
//
// WHEN THIS IS WORTH IT, AND WHEN IT IS NOT.
//
// For the coach as shipped, it is not. Reviewing a proposal is one stateless
// call — prompt in, JSON out — and ADK's reason for existing is everything
// around that call: tools, sessions, memory, sub-agents, delegation. Use
// `gemini.js` and you get the same review over one POST and no dependency.
//
// It becomes worth it the moment you want the coach to check something rather
// than only read something. Give it a tool that fetches the team's repository
// and it can say "you describe a trained model, and there is no training code
// in the repo" — which is the single most useful sentence a reviewer can write
// and one no amount of prompting can get from the proposal text alone. That is
// a real agent loop, and this is where you start it.
//
// Installed separately and on purpose:
//
//     npm install @google/adk
//
// It is declared as an OPTIONAL PEER dependency, not an optional one. The
// difference is the whole point: npm installs optionalDependencies by default,
// so `optionalDependencies` would put 4.6 MB of agent framework into every
// clone of a platform that advertises one runtime dependency. An optional peer
// is not installed unless you ask for it, and this file is imported dynamically
// so nothing loads it unless the config names it.
//
// Written against @google/adk 1.6.0, and checked against the installed package
// rather than the docs alone: `LlmAgent`, `InMemoryRunner`, `runner.runAsync`
// and `sessionService.createSession({ appName, userId })` returning a session
// with `id` and `state` are all verified. What is NOT verified here is the
// event stream — reaching it needs a live API key — so `harvest` reads both
// documented routes to the result instead of betting on one.
import { assemble, RESPONSE_SCHEMA, parseResult } from '../prompt.js'

export const name = 'adk'

/** Same reasoning as the Gemini provider: pin it, do not float it. */
export const DEFAULT_MODEL = 'gemini-3.6-flash'

const APP = 'community-agent-coach'
const OUTPUT_KEY = 'review'

/**
 * Load ADK only if this provider is actually used.
 *
 * The error matters. A missing optional dependency surfaces as a module
 * resolution failure three frames deep, at the moment a sweep runs, which is
 * usually the night before a deadline. Say what to install instead.
 */
async function load(mod, importer = () => import('@google/adk')) {
  if (mod) return mod
  try {
    return await importer()
  } catch (e) {
    throw new Error(
      'coach: provider "adk" needs @google/adk, which is not installed. ' +
      'Run `npm install @google/adk`, or set coach.provider to "gemini" ' +
      `(same review, no dependency). Original error: ${e.message}`,
    )
  }
}

/**
 * Pull the finished review out of a completed run.
 *
 * ADK documents `outputKey` as writing the structured result into session state,
 * and separately yields the response as events. The API reference does not
 * settle which of those a caller should read, so this reads state first and
 * falls back to the text of the events — rather than picking one and having the
 * coach return nothing on a version where the other is true.
 */
async function harvest(runner, { userId, sessionId, collected }) {
  const session = await runner.sessionService
    .getSession({ appName: APP, userId, sessionId })
    .catch(() => null)

  const stored = session?.state?.[OUTPUT_KEY]
  if (stored) return stored

  if (!collected.trim()) {
    throw new Error('coach: adk produced no output — neither session state nor any response event carried a result')
  }
  return collected
}

export async function ask(input, {
  model = DEFAULT_MODEL,
  userId = 'organiser',
  adk = null,          // inject the module in tests; loaded dynamically otherwise
  importer,            // inject the failure, to prove the install hint is right
  signal,
} = {}) {
  const { LlmAgent, InMemoryRunner } = await load(adk, importer)
  const { system, user } = assemble(input)

  const agent = new LlmAgent({
    name: 'proposal_coach',
    model,
    description: 'Reviews a hackathon proposal against the event rubric.',
    instruction: system,
    // The same schema object the Gemini provider constrains against. ADK takes
    // a `@google/genai` Schema, whose Type enum members are the plain strings
    // this uses ('OBJECT', 'STRING') — so the contract is shared, and there is
    // no second place for the two providers to drift apart.
    outputSchema: RESPONSE_SCHEMA,
    outputKey: OUTPUT_KEY,
    // ADK sets both of these itself when an outputSchema is present, and logs a
    // warning saying so. Setting them here says the same thing quietly — forty
    // proposals would otherwise mean forty identical warnings in the sweep log,
    // and a log that always contains warnings is a log nobody reads.
    disallowTransferToParent: true,
    disallowTransferToPeers: true,
  })

  const runner = new InMemoryRunner({ agent, appName: APP })
  const session = await runner.sessionService.createSession({ appName: APP, userId })
  const sessionId = session?.id
  if (!sessionId) throw new Error('coach: adk created a session with no id')

  let collected = ''
  for await (const event of runner.runAsync({
    userId,
    sessionId,
    newMessage: { role: 'user', parts: [{ text: user }] },
    ...(signal ? { abortSignal: signal } : {}),
  })) {
    // Partial events are streaming fragments of something that also arrives
    // whole. Concatenating both would produce doubled text that then fails to
    // parse as JSON, which is a confusing way to learn this.
    if (event?.partial) continue
    for (const part of event?.content?.parts || []) {
      if (part?.text) collected += part.text
    }
  }

  return parseResult(await harvest(runner, { userId, sessionId, collected }), { provider: 'adk' })
}
