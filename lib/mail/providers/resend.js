// Resend. Has a real batch endpoint, so sendBatch is worth implementing.
export const name = 'resend'
const API = 'https://api.resend.com'

import { RateLimited, retryAt, classify, MAX_BURST_WAIT_MS } from '../../limits.js'

const payload = (m) => ({
  from: m.from,
  to: [].concat(m.to),
  ...(m.cc?.length ? { cc: [].concat(m.cc) } : {}),
  ...(m.replyTo ? { reply_to: m.replyTo } : {}),
  subject: m.subject,
  ...(m.text ? { text: m.text } : {}),
  ...(m.html ? { html: m.html } : {}),
  ...(m.tags ? { tags: Object.entries(m.tags).map(([k, v]) => ({ name: k, value: String(v) })) } : {}),
  // A reply that does not carry these lands as a new conversation, and the
  // person sees an answer with no sight of the question they asked.
  ...(m.inReplyTo ? {
    headers: {
      'In-Reply-To': m.inReplyTo,
      References: m.references || m.inReplyTo,
      ...(m.headers || {}),
    },
  } : (m.headers ? { headers: m.headers } : {})),
})

async function post(path, body, key, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  // Why the loop remembers why it is still going: it retries both a burst
  // limit and a 5xx, and it used to end the same way whichever had happened —
  // "still rate-limited after 5 attempts". A provider that is simply down then
  // reads as a provider that is throttling us, and the operator waits for a
  // window to lift that was never the problem. The wrong diagnosis is the same
  // class of failure as the wrong count.
  let last = null
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetchImpl(`${API}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    if (r.status === 429) {
      const text = await r.text().catch(() => '')
      const when = retryAt(r.headers, text)
      // A quota is not something to retry. Saying so immediately, with the time
      // it lifts, is more useful than five more attempts that cannot succeed
      // and on some providers push the window further out.
      if (classify(when, text) === 'quota') throw new RateLimited('quota', when, text.slice(0, 160))
      last = { kind: 'burst', status: 429 }
      const wait = when ? Math.min(when.getTime() - Date.now(), MAX_BURST_WAIT_MS) : 500 * 2 ** attempt
      await sleep(Math.max(0, wait))
      continue
    }
    if (r.status >= 500) {
      last = { kind: 'server', status: r.status }
      await sleep(500 * 2 ** attempt)
      continue
    }

    const data = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(`resend ${r.status}: ${JSON.stringify(data).slice(0, 200)}`)
    return data
  }
  // Whichever it actually was, said in those words.
  if (last?.kind === 'server') {
    throw new Error(`resend ${last.status}: still failing after 5 attempts — the provider is erroring, not throttling`)
  }
  throw new RateLimited('burst', null, 'still rate-limited after 5 attempts')
}

export async function send(message, { apiKey, ...opts } = {}) {
  const d = await post('/emails', payload(message), apiKey, opts)
  // No id means we do not know that it went, and a send we cannot confirm must
  // not be reported as one — the ledger would suppress the retry for ever.
  if (!d?.id) throw new Error(`resend: accepted the request but returned no id (${JSON.stringify(d).slice(0, 120)})`)
  return { id: d.id }
}

export async function sendBatch(messages, { apiKey, ...opts } = {}) {
  const out = []
  // 100 is Resend's documented ceiling per batch call.
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100)
    let d
    try {
      d = await post('/emails/batch', chunk.map(payload), apiKey, opts)
    } catch (err) {
      // A QUOTA ON THE SECOND CHUNK DOES NOT UNSEND THE FIRST.
      //
      // This used to throw straight out of the loop, discarding every id
      // already collected. Those messages had gone — a hundred people had the
      // email — and the caller got an exception instead of the ids, so no
      // ledger row was written for any of them and the next run sent the whole
      // batch again. The ledger exists to make "never twice" true; losing the
      // confirmations is the one way to break it while looking like caution.
      //
      // So the partial result travels ON the error. The caller records what is
      // confirmed and reports the rest as unattempted, which is what it already
      // does for the one-at-a-time path.
      err.results = out
      throw err
    }
    const ids = d?.data || []
    // Results come back positionally. If the count does not match we cannot say
    // which message each id belongs to, so every one in the chunk is returned
    // unconfirmed rather than guessed at.
    if (ids.length !== chunk.length) {
      for (let j = 0; j < chunk.length; j++) out.push({ id: null, error: 'batch returned an unexpected number of results' })
      continue
    }
    out.push(...ids.map((x) => (x?.id ? { id: x.id } : { id: null, error: 'no id returned' })))
  }
  return out
}
