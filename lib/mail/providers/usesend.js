// useSend (github.com/usesend/usesend) — open-source sending infrastructure on
// top of Amazon SES, available as a hosted service or self-hosted.
//
// Worth having as a first-class provider rather than pointing the SMTP adapter
// at it, for one operational reason: this platform runs on serverless functions
// where every invocation is a cold process. SMTP wants a pooled connection and
// a handshake; over HTTP a send is one request that either returns an id or
// does not. The SMTP path still works and is the right answer on a long-lived
// host — this is the one for the deployment we actually have.
//
// The base URL is configurable because self-hosting is the point of the
// project. Left unset it is the hosted service, which is where an API key
// beginning `us_` comes from.
export const name = 'usesend'

import { RateLimited, retryAt, classify, MAX_BURST_WAIT_MS } from '../../limits.js'

const DEFAULT_BASE = 'https://app.usesend.com'

// Trailing slashes are the classic way to end up requesting `//api/v1/emails`,
// which some proxies answer with a redirect that drops the Authorization
// header — a 401 that looks exactly like a bad key.
const apiRoot = (base) => `${String(base || DEFAULT_BASE).replace(/\/+$/, '')}/api/v1`

const payload = (m) => ({
  from: m.from,
  to: [].concat(m.to),
  ...(m.cc?.length ? { cc: [].concat(m.cc) } : {}),
  ...(m.replyTo ? { replyTo: m.replyTo } : {}),
  subject: m.subject,
  ...(m.text ? { text: m.text } : {}),
  ...(m.html ? { html: m.html } : {}),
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

// useSend reports failures as { error: { code, message } }. Pulling the message
// out matters more here than with most providers: the codes it uses are
// specific enough to act on, and burying them inside a JSON blob turns
// "domain not verified" into an unreadable line in a log.
function describe(status, data) {
  const e = data?.error
  if (e?.code || e?.message) return `usesend ${status} ${e.code || ''}: ${e.message || ''}`.replace(/\s+/g, ' ').trim()
  return `usesend ${status}: ${JSON.stringify(data).slice(0, 200)}`
}

async function post(path, body, { apiKey, baseUrl, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const url = `${apiRoot(baseUrl)}${path}`
  // Remembering WHY it is still going. The loop retries a burst limit and a
  // 5xx alike and used to end both the same way — "still rate-limited after 5
  // attempts" — so a provider that is simply down read as one that is
  // throttling us, and the operator waited for a window that was never the
  // problem. A confidently wrong diagnosis is worse than no diagnosis.
  let last = null
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    if (r.status === 429) {
      const text = await r.text().catch(() => '')
      const when = retryAt(r.headers, text)
      // A quota is not something to retry. Saying so immediately, with the time
      // it lifts, is more useful than five more attempts that cannot succeed.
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
    if (!r.ok) throw new Error(describe(r.status, data))
    return data
  }
  // Whichever it actually was, said in those words.
  if (last?.kind === 'server') {
    throw new Error(`usesend ${last.status}: still failing after 5 attempts — the provider is erroring, not throttling`)
  }
  throw new RateLimited('burst', null, 'still rate-limited after 5 attempts')
}

export async function send(message, ctx = {}) {
  const d = await post('/emails', payload(message), ctx)
  // No id means we do not know that it went, and a send we cannot confirm must
  // not be reported as one — the ledger would suppress the retry for ever.
  if (!d?.emailId) throw new Error(`usesend: accepted the request but returned no emailId (${JSON.stringify(d).slice(0, 120)})`)
  return { id: d.emailId }
}

export async function sendBatch(messages, ctx = {}) {
  const out = []
  // 100 is the documented ceiling per batch call; the API rejects the request
  // outright above it rather than truncating.
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100)
    let d
    try {
      d = await post('/emails/batch', chunk.map(payload), ctx)
    } catch (err) {
      // A QUOTA ON THE SECOND CHUNK DOES NOT UNSEND THE FIRST. Throwing out of
      // the loop discarded every id already collected — a hundred people had
      // the email, no ledger row was written for any of them, and the next run
      // sent it to them again. The partial result travels on the error so the
      // caller can record what is confirmed and report the rest as unattempted.
      err.results = out
      throw err
    }
    const ids = d?.data || []
    // Results come back positionally. If the count does not match we cannot say
    // which message each id belongs to, so every one in the chunk is returned
    // unconfirmed rather than guessed at — an id attached to the wrong
    // recipient writes a ledger row that stops the right one ever being sent.
    if (ids.length !== chunk.length) {
      for (let j = 0; j < chunk.length; j++) out.push({ id: null, error: 'batch returned an unexpected number of results' })
      continue
    }
    out.push(...ids.map((x) => (x?.emailId ? { id: x.emailId } : { id: null, error: 'no emailId returned' })))
  }
  return out
}
