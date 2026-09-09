// What this community can count about itself, without asking a visitor's
// browser to report anything.
//
// Page views need an analytics script and answer "how many people looked".
// Everything here comes out of rows the site already wrote and answers the
// questions that change what you do next: whether people come back, whether
// the room is growing, and whether anybody who registered was quietly never
// told so.
//
// NONE OF THESE RETURN A PERSON. They return counts, and the one place a list
// would be useful — who never got their confirmation — returns addresses
// because the only reason to look at it is to go and fix it.
import { db } from './db.js'

/**
 * Registrations per month, oldest first.
 *
 * The shape of a community over time, which a single total cannot show: fifty
 * registrations is a different thing depending on whether they arrived across
 * four years or in the last two months.
 */
export async function registrationsByMonth() {
  const sql = db()
  return sql`
    select to_char(date_trunc('month', received_at), 'YYYY-MM') as month,
           count(*)::int as registrations,
           count(distinct lower(email))::int as people
    from registrations
    group by 1 order by 1`
}

/**
 * How many people have registered for more than one gathering.
 *
 * THE NUMBER THAT SAYS WHETHER THIS IS A COMMUNITY OR A SERIES OF ONE-OFFS.
 * A room full of new faces every time is a marketing result; a room where a
 * third of people came last time is a community, and they are different things
 * to be running.
 *
 * Counted on distinct event_slug, not on rows: somebody who registered twice
 * for the same event by accident has not come back, they have double-clicked.
 */
export async function repeatAttendees() {
  const sql = db()
  const rows = await sql`
    select events, count(*)::int as people from (
      select lower(email) as who, count(distinct event_slug)::int as events
      from registrations where event_slug <> '' group by 1
    ) t group by 1 order by 1`
  const total = rows.reduce((a, r) => a + r.people, 0)
  const returning = rows.filter((r) => r.events > 1).reduce((a, r) => a + r.people, 0)
  return {
    people: total,
    returning,
    // Guarded, because a community with no registrations yet should read 0%
    // rather than NaN on somebody's dashboard.
    rate: total ? Math.round((returning / total) * 100) : 0,
    // The long tail: how many have been to three, four, five.
    distribution: rows.map((r) => ({ events: r.events, people: r.people })),
  }
}

/**
 * Registrations that never produced a confirmation email.
 *
 * The check nobody would think to run, and the one this codebase exists to
 * make possible. A send is recorded in mail_sends only when a provider returned
 * an id, so a registration with no matching ledger row is somebody who filled
 * in the form, saw "you are registered", and was never told anything.
 *
 * A DATE CUTOFF IS NOT ENOUGH, and assuming it was cost a real deployment this
 * panel the first time it mattered. Imported history carries `received_at` of
 * the moment it was imported, not the day somebody actually registered — so
 * four years of migrated rows land on the wrong side of any cutoff and the
 * panel reads "67 people were never told", every one of them a row that never
 * had a confirmation to send. A number that is 67 when the answer is 0 does
 * not merely mislead; it trains whoever reads it to ignore the panel, and the
 * day a real one appears it is the sixty-eighth line of noise.
 *
 * So imports are excluded by what they ARE rather than by when they happened
 * to be written. THE CONTRACT IS `payload.importedFrom`: anything that bulk
 * loads historical registrations must set it, naming where the rows came from.
 * Nothing in this repository writes it yet — the public form does not import —
 * so today the clause matches nothing and costs nothing, and the first
 * importer to arrive inherits a panel that is already correct.
 *
 * `since` is kept for the genuinely time-based question and is configured
 * through site.mailLiveFrom, never guessed.
 */
export async function unconfirmed({ since = null } = {}) {
  const sql = db()
  const rows = since
    ? await sql`
        select r.email, r.name, r.event_slug, r.received_at
        from registrations r
        left join mail_sends m
          on m.kind = 'registration-confirmation'
         and m.recipient_key = r.event_slug || ':' || lower(r.email)
        where m.id is null
          and not (r.payload ? 'importedFrom')
          and r.received_at >= ${since}
        order by r.received_at desc limit 100`
    : await sql`
        select r.email, r.name, r.event_slug, r.received_at
        from registrations r
        left join mail_sends m
          on m.kind = 'registration-confirmation'
         and m.recipient_key = r.event_slug || ':' || lower(r.email)
        where m.id is null
          and not (r.payload ? 'importedFrom')
        order by r.received_at desc limit 100`
  return rows.map((r) => ({ email: r.email, name: r.name, event: r.event_slug, at: r.received_at }))
}

/**
 * Everything above, in one round trip.
 *
 * @param {string|null} since ISO date. Confirmations are only asked about from
 *   this date on, so four years of imported history does not read as four years
 *   of failed sends.
 */
export async function insights({ since = null } = {}) {
  const [months, repeat, missing] = await Promise.all([
    registrationsByMonth(),
    repeatAttendees(),
    unconfirmed({ since }),
  ])
  return { months, repeat, unconfirmed: missing, unconfirmedSince: since }
}
