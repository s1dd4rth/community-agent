// What people want the next session to be about.
//
// A community's programme is usually decided by whoever is in the organisers'
// group chat, which is a small and self-selecting sample of the people it is
// for. This is the cheapest way to widen it: one box on the front page, one
// sentence required, no account.
//
// EVERYTHING EXCEPT THE SENTENCE IS OPTIONAL, and that is the whole design.
// The person worth hearing from is the one who is not already an organiser and
// has thirty seconds. Every extra required field is a reason for exactly that
// person to close the tab, and a name is worth nothing if the cost of asking
// for it is the suggestion itself.
//
// NOTHING HERE IS EVER RENDERED PUBLICLY. A suggestion is not a comment: it
// arrived from somebody who was answering the organisers, not posting to an
// audience, and publishing it would be a use they did not agree to. It also
// makes the box a target the moment it becomes a way to get words onto a page.
import { db } from './db.js'

// Long enough for a real thought with a sentence of context, short enough that
// a paste of somebody's whole newsletter is refused rather than stored.
export const MAX_TOPIC = 500

/**
 * Record one suggestion.
 *
 * Append-only, like the registration log it sits beside, and for the same
 * reason: what somebody submitted is a fact about a moment, and editing it in
 * place loses the only record of what was actually said.
 *
 * There is deliberately no uniqueness constraint. Two people asking for the
 * same topic is not a duplicate to be collapsed — it is the signal.
 *
 * @returns {{id: number}} the row, so a caller can report an id it observed
 */
export async function suggestTopic({ topic, name = null, email = null }) {
  const text = String(topic || '').trim()
  if (!text) throw new Error('topics: a suggestion needs a topic')
  const sql = db()
  const rows = await sql`
    insert into topic_suggestions (topic, name, email)
    values (${text.slice(0, MAX_TOPIC)}, ${name || null}, ${email ? String(email).toLowerCase() : null})
    returning id`
  return rows[0]
}

/**
 * The most recent suggestions, for whoever is planning the next session.
 *
 * An organiser tool, not a page. The email column comes back because the
 * follow-up — "we are running yours, will you come" — is the entire point of
 * having collected it.
 */
export async function recentTopics(limit = 50) {
  const sql = db()
  // `id desc` is a tiebreaker, not decoration. Suggestions arrive in bursts —
  // an announcement goes out and six land in the same second — and ordering on
  // the timestamp alone leaves those six in whatever order the database feels
  // like, differently on each read. An organiser working down the list would
  // see it reshuffle under them.
  return sql`
    select id, topic, name, email, received_at
    from topic_suggestions
    order by received_at desc, id desc
    limit ${Math.min(Number(limit) || 50, 200)}`
}

/**
 * How many have come in, and how many left a way to reply.
 *
 * Both numbers, because they answer different questions: the first is whether
 * the box is working at all, and the second is how much of it can be acted on
 * rather than only counted.
 */
export async function topicStats() {
  const sql = db()
  const [row] = await sql`
    select count(*)::int as total,
           count(email)::int as contactable,
           max(received_at) as latest
    from topic_suggestions`
  return row || { total: 0, contactable: 0, latest: null }
}
