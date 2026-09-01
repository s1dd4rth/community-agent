// Who has asked not to be written to.
//
// This is the shortest module here and the one with the least room for
// cleverness. Somebody who unsubscribed said one clear thing; a system that
// forgets it is not making a mistake, it is ignoring them.
//
// IT FAILS CLOSED. Every function that answers "may we write to this person"
// treats a database it cannot reach as a no. That is the opposite of how the
// rest of this codebase handles a wobbly database — the pageview counter loses
// the count and carries on — and the difference is the consequence. A lost
// count is a lost count. A send to somebody who opted out is unrecallable, and
// arrives with their name on it.
import { db } from './db.js'

/**
 * Record an opt-out. Idempotent: asking twice is not an error.
 *
 * @returns {{email: string, created: boolean}} `created` distinguishes a
 *   decision recorded now from one already on file. Both are successes and
 *   neither is a failure — but a caller that counts them the same reports
 *   "recorded 37 unsubscribes" on a run that changed nothing, which is a true
 *   sentence describing an event that did not happen. `returning` is what makes
 *   the difference observable: `do nothing` returns no row.
 */
export async function optOut(email, { source = 'manual', note = null } = {}) {
  const who = String(email || '').trim().toLowerCase()
  if (!who) throw new Error('optouts: no address')
  const sql = db()
  const rows = await sql`
    insert into mail_optouts (email, source, note) values (${who}, ${source}, ${note})
    on conflict (email) do nothing
    returning email`
  return { email: who, created: rows.length > 0 }
}

/**
 * The set of addresses that must not be written to.
 *
 * A Set rather than a per-address query, because the caller is almost always
 * about to check a hundred of them and a hundred round trips is how a send
 * becomes slow enough that somebody interrupts it halfway.
 *
 * @throws if the database cannot be read. Deliberately: see the header.
 */
export async function optedOut() {
  const sql = db()
  const rows = await sql`select email from mail_optouts`
  return new Set(rows.map((r) => r.email))
}

/**
 * Split a list of addresses into those we may write to and those we may not.
 *
 * Returns both halves because the second is not noise to be discarded — the
 * count of people being skipped is part of what a human approves before a send
 * goes out, and a run that quietly mails 40 of 52 without saying why is the
 * kind of report AGENTS.md was written about.
 */
export async function partition(emails) {
  const blocked = await optedOut()
  const allowed = []
  const suppressed = []
  for (const e of emails) {
    const who = String(e || '').trim().toLowerCase()
    if (!who) continue
    ;(blocked.has(who) ? suppressed : allowed).push(who)
  }
  return { allowed, suppressed }
}

/** How many, for a dashboard that should say so plainly. */
export async function countOptOuts() {
  const sql = db()
  const [row] = await sql`select count(*)::int as n from mail_optouts`
  return row?.n || 0
}
