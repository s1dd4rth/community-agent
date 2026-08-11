// Rate limits, and the difference between the two kinds.
//
// This lived under mail/ until the coach needed it too. Nothing here is about
// mail: a model provider rate-limits on exactly the same two axes, and a
// proposal sweep that retries through a daily cap fails the same way a mail run
// does — quietly, for hours, while every attempt makes it worse.
//
// A 429 means one of two completely different things, and treating them alike
// is how a run turns into a bad afternoon:
//
//   A BURST LIMIT is "too many in this second". It clears in seconds, the fix
//   is to wait and carry on, and backing off is exactly right.
//
//   A QUOTA is "too many today". It clears in hours. Retrying does not help,
//   and on some providers each attempt while you are over the line pushes the
//   window further out — so the loop that means well makes the outage longer.
//
// This was written after watching both. A per-second limit was retried through
// and delivered 372 messages. A per-day limit was retried through and delivered
// nothing for an afternoon, while every attempt moved the deadline: 08:57, then
// 09:24, then later still. The code could not tell the two apart because it
// only ever looked at the number 429.
//
// So the provider says which it is, and the caller gets to decide. A burst
// limit is handled inside the provider and never surfaces. A quota stops the
// run and reports when it lifts, because the only useful response is to come
// back later — and to know that nothing after the stopping point was sent.

/** How long we will sit inside a provider call waiting out a burst limit. */
export const MAX_BURST_WAIT_MS = 60_000

export class RateLimited extends Error {
  /**
   * @param {'burst'|'quota'} scope
   * @param {Date|null} retryAt  when the provider says the window reopens
   * @param {string} detail      whatever the provider said, verbatim
   * @param {string} subject     what was being rate limited — 'mail', 'coach'
   */
  constructor(scope, retryAt, detail = '', subject = 'mail') {
    const when = retryAt ? ` until ${retryAt.toISOString()}` : ''
    // "Nothing further was sent" is the load-bearing half of this sentence. The
    // person reading it needs to know the run stopped, not merely that it
    // complained, or they will assume the rest went out.
    super(scope === 'quota'
      ? `${subject}: quota reached${when}. Nothing further was sent — resume after that time.${detail ? ` (${detail})` : ''}`
      : `${subject}: rate limited${when}.${detail ? ` (${detail})` : ''}`)
    this.name = 'RateLimited'
    this.scope = scope
    this.retryAt = retryAt || null
  }

  get waitMs() {
    return this.retryAt ? Math.max(0, this.retryAt.getTime() - Date.now()) : 0
  }
}

/**
 * Work out when a rate-limited response says we may try again.
 *
 * Providers disagree on how to say it: a Retry-After header in seconds, the
 * same header as an HTTP date, or a timestamp buried in the message body
 * ("Retry after 2026-08-10T09:24:05.798Z"). Read all three — the one that is
 * missing is the one your provider uses.
 *
 * @returns {Date|null}
 */
export function retryAt(headers, body = '', now = Date.now()) {
  const h = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? null
  if (h != null && String(h).trim() !== '') {
    const secs = Number(h)
    if (Number.isFinite(secs)) return new Date(now + secs * 1000)
    const asDate = new Date(String(h))
    if (!Number.isNaN(asDate.getTime())) return asDate
  }
  const inBody = String(body).match(/retry[ -]?after[: ]+(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)/i)
  if (inBody) {
    const d = new Date(inBody[1])
    if (!Number.isNaN(d.getTime())) return d
  }
  return null
}

/**
 * Burst or quota?
 *
 * The signal is how long we are told to wait. Anything we could plausibly sleep
 * through inside one call is a burst; a wait measured in minutes or hours is a
 * quota whatever the provider chooses to call it. When nothing says how long,
 * the wording usually does — "daily", "per day", "quota" — and if even that is
 * absent we assume a burst, because a burst wrongly treated as a quota costs a
 * pause, while a quota wrongly treated as a burst costs the afternoon.
 */
export function classify(when, body = '', now = Date.now()) {
  if (when && when.getTime() - now > MAX_BURST_WAIT_MS) return 'quota'
  if (/\b(daily|per[- ]day|quota|user-rate limit exceeded)\b/i.test(String(body))) return 'quota'
  return 'burst'
}
