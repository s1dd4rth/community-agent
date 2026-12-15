// Mentor notes on a team.
//
// A note is ADVICE, never a score. Mentors advise, judges score — and the
// separation has to hold in the data or a mentor's opinion quietly becomes a
// result. Points here are a recommendation that sits beside the note for the
// panel to read.
//
// Three failures this module exists to prevent, all of which happened:
//
//   A save that failed looked exactly like one that succeeded. fetch does not
//   throw on a 4xx, so the old code cleared the textarea whatever came back — a
//   mentor in a noisy room watched their note vanish and had every reason to
//   think it was filed. save() here returns a result the caller must check, and
//   never reports success it did not get.
//
//   Points-only was impossible. The button offered "save note & points" and the
//   guard required a note, so a mentor who rated a team without writing prose
//   pressed save and got nothing, with no explanation.
//
//   Partial ratings could not be told from considered low ones. All dimensions
//   or none.
import { db } from './db.js'
import { loadConfig } from './config.js'
import { viewFor, requireEventSlug } from './events.js'
import { validateCard } from './judging.js'

export async function save(teamCode, { author, note = '', needsHelp = false, points = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const config = viewFor(await loadConfig(), eventSlug, 'mentorNotes')
  if (!author) return { ok: false, error: 'a note must say who wrote it' }

  let clean = null
  if (points && Object.keys(points).length) {
    // Mentor notes do not need judging, so an event may have no rubric — and
    // then there is nothing for points to be measured against. Said, rather
    // than a TypeError on the dimensions that are not there.
    const dims = config.rubric?.dimensions
    if (!dims?.length) {
      return { ok: false, error: 'this event has no rubric, so points cannot be recorded. Write a note instead.' }
    }
    // A partial rating cannot be told apart from a considered low one, so it is
    // not stored at all.
    const v = validateCard(points, dims)
    if (v.error) return { ok: false, error: `${v.error}. Set every dimension or none.` }
    clean = v.values
  }
  // Either is enough. Requiring prose alongside points is what made
  // points-only silently do nothing.
  if (!note.trim() && !clean) return { ok: false, error: 'write a note, or set all the points, or both' }

  const [t] = await sql`select id, code, name from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) return { ok: false, error: 'unknown_team' }

  const [row] = await sql`
    insert into mentor_notes (event_slug, team_id, author, note, needs_help, points)
    values (${eventSlug}, ${t.id}, ${author}, ${note.trim().slice(0, 2000)}, ${!!needsHelp},
            ${clean ? JSON.stringify(clean) : null})
    returning id, at`
  return {
    ok: true, id: row.id, at: row.at, team: t.name,
    // What the caller should tell the mentor. Written here so every surface
    // says the same thing, and so "saved" is never inferred from a cleared form.
    confirmation: needsHelp
      ? `Saved and flagged — ${t.name} needs help. An organiser sees the flag and someone will go back to them.`
      : `Saved for ${t.name}. Visible to the organisers and to whoever sees this team next, so they will not repeat your advice.`,
  }
}

/** Earlier notes, so the next mentor does not repeat the last one's advice. */
export async function forTeam(teamCode, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select m.author, m.note, m.needs_help, m.points, m.at
    from mentor_notes m join teams t on t.id = m.team_id
    where t.event_slug = ${eventSlug} and t.code = ${teamCode} order by m.at desc`
}

/** Teams a mentor flagged. The queue an organiser should actually work. */
export async function needingHelp({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select distinct on (t.code) t.code, t.name, t.attributes, m.author, m.note, m.at
    from mentor_notes m join teams t on t.id = m.team_id
    where m.event_slug = ${eventSlug} and m.needs_help and t.archived_at is null
    order by t.code, m.at desc`
}

/**
 * Who has been seen, and who has not.
 *
 * The number that mattered last time: 56 of 111 teams reviewed, so 55 were
 * never visited — including the largest project in the event. Mentors work room
 * by room and run out of evening, and nothing surfaces that until somebody asks.
 */
export async function coverage({ eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const rows = await sql`
    select t.code, t.name, t.attributes, count(m.id)::int notes,
           string_agg(distinct m.author, ', ') as authors
    from teams t left join mentor_notes m on m.team_id = t.id
    where t.event_slug = ${eventSlug} and t.archived_at is null and t.is_fixture = false and t.status = 'validated'
    group by t.code, t.name, t.attributes order by notes, t.code`
  return {
    seen: rows.filter((r) => r.notes > 0).length,
    unseen: rows.filter((r) => r.notes === 0),
    byMentor: await sql`
      select author, count(*)::int notes, count(*) filter (where needs_help)::int flagged,
             count(points)::int scored
      from mentor_notes where event_slug = ${eventSlug} group by author order by notes desc`,
  }
}
