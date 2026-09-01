// Resend's audience and contact API.
//
// WHAT THIS IS FOR, AND WHAT IT IS NOT FOR.
//
// It is not a second copy of who attended what. That lives in `registrations`,
// keyed by event, queryable, and it is the source of truth — a Resend contact
// carries an address, a name and an unsubscribed flag, and nothing else. There
// is no tag field and no way to ask it a question. Mirroring attendance into it
// would create two records that drift, and the one that drifts is always the
// one nobody is looking at.
//
// It is for the one thing Resend genuinely owns: OPT-OUT. A broadcast sent from
// an audience carries an unsubscribe link and List-Unsubscribe headers, and
// Resend honours the result whether or not this platform ever hears about it.
// So the audience exists to receive those decisions, and this module exists to
// push people into it and pull their decisions back.
//
// Every function reports what the API returned rather than what it hoped for.
const API = 'https://api.resend.com'

async function call(method, path, { apiKey, body, fetchImpl = fetch } = {}) {
  if (!apiKey) throw new Error('contacts: RESEND_API_KEY is not set')
  const r = await fetchImpl(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) {
    // Resend puts the useful sentence in `message`. Surfacing it matters more
    // here than in the send path, because the errors this hits are things like
    // "audiences are not available on your plan" — an answer, not a fault.
    const said = data?.message || data?.error?.message || JSON.stringify(data).slice(0, 200)
    const err = new Error(`resend ${r.status}: ${said}`)
    err.status = r.status
    err.body = data
    throw err
  }
  return data
}

/**
 * Follow `has_more` to the end of a list endpoint.
 *
 * EVERY page, because a truncated list is read here as a complete one and both
 * directions of the sync then go wrong quietly. A short `known` set means
 * people already in the audience get pushed again; a short contact list means
 * an unsubscribe past the first page is never brought back, and that is the
 * direction the whole script exists for. Neither failure raises anything — the
 * request succeeds, the answer is just partial.
 *
 * Resend pages with `limit` (100 max), `after` (an id), and `has_more`.
 *
 * @param cap A stop, so a malformed `has_more` that is always true cannot spin
 *   for ever. Reached, it throws rather than returning a partial list as if it
 *   were whole — the caller must never mistake "we gave up" for "that is all".
 */
async function pages(path, ctx, { cap = 200 } = {}) {
  const out = []
  let after = null
  for (let i = 0; i < cap; i++) {
    const q = new URLSearchParams({ limit: '100', ...(after ? { after } : {}) })
    const d = await call('GET', `${path}?${q}`, ctx)
    const batch = d?.data || []
    out.push(...batch)
    if (!d?.has_more || !batch.length) return out
    after = batch[batch.length - 1]?.id
    // No id to page from means the next request would repeat this one for ever.
    if (!after) return out
  }
  throw new Error(`resend: ${path} still reported more after ${cap} pages — refusing to treat a partial list as complete`)
}

/** Every audience on the account. */
export async function listAudiences(ctx) {
  return pages('/audiences', ctx)
}

/** Find an audience by name, or create it. Returns { id, name, created }. */
export async function ensureAudience(name, ctx) {
  const existing = (await listAudiences(ctx)).find((a) => a.name === name)
  if (existing) return { id: existing.id, name: existing.name, created: false }
  const made = await call('POST', '/audiences', { ...ctx, body: { name } })
  if (!made?.id) throw new Error(`resend: created an audience but returned no id (${JSON.stringify(made).slice(0, 120)})`)
  return { id: made.id, name, created: true }
}

/** Everybody in an audience, including whether they have unsubscribed. */
export async function listContacts(audienceId, ctx) {
  return (await pages(`/audiences/${audienceId}/contacts`, ctx)).map((c) => ({
    id: c.id,
    email: String(c.email || '').toLowerCase(),
    unsubscribed: Boolean(c.unsubscribed),
  }))
}

/**
 * Add somebody to an audience.
 *
 * NEVER SETS unsubscribed. Resend's contact API accepts that field, and passing
 * `false` on a re-sync would silently resubscribe every person who had opted
 * out since the last run — turning a routine sync into the exact thing opt-out
 * exists to prevent. The flag is read from Resend and never written back.
 */
export async function addContact(audienceId, { email, firstName = null, lastName = null }, ctx) {
  const d = await call('POST', `/audiences/${audienceId}/contacts`, {
    ...ctx,
    body: {
      email: String(email).toLowerCase(),
      ...(firstName ? { first_name: firstName } : {}),
      ...(lastName ? { last_name: lastName } : {}),
    },
  })
  return { id: d?.id || null }
}

/**
 * Remove somebody from an audience.
 *
 * Used for a correction, not for an unsubscribe — an unsubscribe must stay on
 * record as a decision, and deleting the contact would lose it and let the next
 * sync add them back. This is for an address that was never real: a typo'd
 * domain does not bounce softly, it hard-bounces, and hard bounces are what
 * sending reputation is scored on.
 *
 * Resend accepts either the contact id or the address in the same position.
 */
export async function removeContact(audienceId, idOrEmail, ctx) {
  await call('DELETE', `/audiences/${audienceId}/contacts/${encodeURIComponent(idOrEmail)}`, ctx)
  return { removed: String(idOrEmail).toLowerCase() }
}

/**
 * Who may be pushed into an audience: known here, not there, and NOT OPTED OUT.
 *
 * The third clause is the one that was missing, and leaving it out quietly
 * undid the only direction of the sync that matters. Somebody who unsubscribed
 * through this platform's own page is, by definition, not in the provider's
 * audience yet — so `known` does not have them, and a push that only asks
 * "is this address already there?" adds them back. addContact never sends
 * `unsubscribed`, deliberately and correctly, which means they arrive as a
 * SUBSCRIBED contact and the next broadcast reaches somebody who asked to be
 * left alone. The out direction handing back the people the in direction just
 * removed is worse than not syncing at all.
 *
 * Pure, and takes both sets as arguments, so the rule can be tested without a
 * database or a provider. `blocked` must come from optedOut(), which throws
 * rather than returning an empty set when the table cannot be read: an empty
 * set here would mean "nobody has opted out" and push everybody.
 *
 * @returns {{add: object[], suppressed: object[]}} both halves, because the
 *   count that was skipped is part of what a human reads before approving.
 */
export function pushable(people, { known, blocked }) {
  const add = []
  const suppressed = []
  for (const p of people) {
    const email = String(p?.email || '').trim().toLowerCase()
    if (!email || known.has(email)) continue
    ;(blocked.has(email) ? suppressed : add).push({ ...p, email })
  }
  return { add, suppressed }
}

/** A name split the way Resend wants it, without inventing a surname. */
export function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return { firstName: null, lastName: null }
  if (parts.length === 1) return { firstName: parts[0], lastName: null }
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') }
}
