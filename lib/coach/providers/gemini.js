// Gemini over plain HTTP. No dependency, no SDK, no build step.
//
// This is the provider to use unless you have a reason not to. A proposal
// review is one stateless call: a prompt in, a JSON object out, no tools, no
// memory, no conversation. Everything an agent framework is for is unused here,
// so what is left is a POST — and a POST that the platform's one-dependency
// promise survives intact.
//
// If you later want the coach to DO things — read the team's repository, check
// whether the dataset they cite exists — that is the point at which a framework
// starts earning its keep, and `adk.js` next door is the way in.
import { RateLimited, retryAt, classify, MAX_BURST_WAIT_MS } from '../../limits.js'
import { assemble, RESPONSE_SCHEMA, parseResult } from '../prompt.js'

export const name = 'gemini'

const API = 'https://generativelanguage.googleapis.com/v1beta'

/**
 * Pinned, not "latest".
 *
 * A floating alias means the model can change in the middle of a review round,
 * and then two teams were held to standards that were not the same. Nobody
 * would ever find that from the outside — the reviews look equally confident.
 * Pin it, and change it deliberately between events.
 */
export const DEFAULT_MODEL = 'gemini-3.6-flash'

export async function ask(input, {
  apiKey = process.env.GEMINI_API_KEY,
  model = DEFAULT_MODEL,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  signal,
} = {}) {
  if (!apiKey) {
    throw new Error('coach: GEMINI_API_KEY is not set. Get one at https://aistudio.google.com/apikey, or set coach.provider to "echo".')
  }

  const { system, user } = assemble(input)
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: {
      // Structured output is the whole reason this is one call and not a
      // parse-and-hope loop. The model is constrained to the schema rather than
      // asked nicely for JSON in the prompt.
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      // Low, not zero. These reviews are compared side by side by an organiser
      // reading forty of them, and near-identical phrasing across teams reads
      // as a form letter and gets trusted less than it should be.
      temperature: 0.3,
    },
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetchImpl(`${API}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    })

    if (r.status === 429) {
      const text = await r.text().catch(() => '')
      const when = retryAt(r.headers, text)
      const scope = classify(when, text)
      // A daily cap is not something to retry. Gemini's free tier has one, it
      // is easy to reach across a cohort of forty proposals, and the run must
      // stop and say so rather than burning the rest of the queue against it.
      if (scope === 'quota') throw new RateLimited('quota', when, text.slice(0, 200), 'coach')
      const waitMs = Math.min(when ? Math.max(0, when.getTime() - Date.now()) : 2 ** attempt * 1000, MAX_BURST_WAIT_MS)
      await sleep(waitMs)
      continue
    }

    if (r.status >= 500) {
      // Transient by definition, and a sweep is resumable, so a short backoff
      // is cheaper than dropping the team to the next run.
      if (attempt < 4) { await sleep(2 ** attempt * 1000); continue }
      throw new Error(`coach: gemini returned ${r.status} after ${attempt + 1} attempts`)
    }

    if (!r.ok) {
      const text = await r.text().catch(() => '')
      throw new Error(`coach: gemini returned ${r.status}: ${text.slice(0, 300)}`)
    }

    const json = await r.json().catch(() => null)

    // A 200 is not an answer. A blocked prompt, a truncated response and a
    // successful review all arrive as 200, and only one of them has text in it
    // — the same shape as the send that reported nine successes and had sent
    // nothing. So read what came back, and name what was wrong with it.
    const candidate = json?.candidates?.[0]
    if (!candidate) {
      const blocked = json?.promptFeedback?.blockReason
      throw new Error(blocked
        ? `coach: gemini refused the prompt (${blocked})`
        : 'coach: gemini returned no candidates')
    }
    if (candidate.finishReason && !['STOP', 'MAX_TOKENS'].includes(candidate.finishReason)) {
      throw new Error(`coach: gemini stopped early (${candidate.finishReason})`)
    }
    const text = (candidate.content?.parts || []).map((p) => p.text).filter(Boolean).join('')
    if (!text.trim()) throw new Error('coach: gemini returned an empty response')

    return parseResult(text, { provider: 'gemini' })
  }

  throw new Error('coach: gemini rate limited on every attempt')
}
