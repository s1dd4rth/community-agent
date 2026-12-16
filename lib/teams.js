// Teams as first-class things.
//
// Identity is the CODE. The name is a label people change their minds about —
// during one weekend, three registrations spelled the same team "Fearless
// Flames", "Fearless frames" and "Fearless Fabulous", and a system keyed on the
// normalised name turned them into three teams with one member each.
//
// Every membership change is an explicit operation with a reason and an actor,
// recorded in team_events. Not because of process, but because "why is she on
// that team?" gets asked while somebody is upset, usually hours later, and the
// answer has to exist.
import { db } from './db.js'
import { nextTeamCode, spokenCode } from './codes.js'
import { requireEventSlug } from './events.js'

// What one teammate says to another across a table.
//
// Not sequential, because a sequential join code lets anybody walk into any
// team by counting. Not derived from the team code either: a derived code
// cannot be changed without changing the code that badges, scans and printed
// artefacts all depend on, so the first leak would be permanent.
//
// Six characters from the shared spoken alphabet — about 729 million
// combinations, far more than a weekend of guessing at any sane request rate,
// and short enough to say twice.
export const newJoinCode = () => spokenCode(6)

/**
 * Normalises what somebody typed: case, and the spaces or hyphens they add
 * unprompted when reading a code aloud in chunks.
 *
 * Deliberately does NOT fold confusable characters. The usual trick is to map
 * O to 0 and I to 1, which works when both are in the alphabet and one is
 * canonical. Here neither is: 0, O, 1, I and L were all excluded from the
 * generator precisely so they never appear. There is nothing to fold them to,
 * and a mapping that invents a target would silently turn one team's code into
 * another team's code.
 */
export const normaliseJoinCode = (raw) =>
  String(raw || '').toUpperCase().replace(/[^0-9A-Z]/g, '')

// Every function below is for ONE event, named by `eventSlug`. A team code or a
// participant code means something only inside an event — TEAM-001 exists in
// each of them.
const log = (sql, eventSlug, teamId, participantId, action, reason, actor) =>
  sql`insert into team_events (event_slug, team_id, participant_id, action, reason, actor)
      values (${eventSlug}, ${teamId}, ${participantId}, ${action}, ${reason || null}, ${actor || null})`

export async function create({ name, track = null, isFixture = false, actor = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  if (!name?.trim()) throw new Error('a team needs a name')
  const code = await nextTeamCode('TEAM', eventSlug)
  // Retried rather than assumed unique. 30^6 makes a collision unlikely and
  // the unique index makes it fatal, and "unlikely" is not a thing to hand a
  // person forming a team ninety seconds before a deadline.
  let t = null
  for (let attempt = 0; attempt < 5 && !t; attempt++) {
    try {
      ;[t] = await sql`
        insert into teams (event_slug, code, name, track, is_fixture, join_code)
        values (${eventSlug}, ${code}, ${name.trim()}, ${track}, ${isFixture}, ${newJoinCode()})
        returning id, code, name, track, status, join_code, event_slug`
    } catch (e) {
      if (!/join_code/.test(String(e.message || e))) throw e
    }
  }
  if (!t) throw new Error('could not allocate a join code')
  await log(sql, eventSlug, t.id, null, 'created', null, actor)
  return t
}

/**
 * Join by the code a teammate read out.
 *
 * Every refusal here names its own reason, because each one has a different
 * remedy and the person reading it is standing next to the teammate who gave
 * them the code.
 */
export async function joinByCode(joinCode, participantCode, { maxSize = 4, actor = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const code = normaliseJoinCode(joinCode)
  if (!code) throw new Error('no_code')

  const [t] = await sql`
    select id, code, name, status, archived_at from teams
    where event_slug = ${eventSlug} and join_code = ${code}`
  if (!t) throw new Error('unknown_code')
  if (t.archived_at) throw new Error('team_archived')

  const [p] = await sql`select id, code, team_id, status from participants
                        where event_slug = ${eventSlug} and code = ${participantCode}`
  if (!p) throw new Error('no_participant')
  if (p.status !== 'active') throw new Error('inactive')
  if (p.team_id === t.id) return { unchanged: true, team: t.code }
  // Leaving a team you are already on is a different conversation, with a
  // reason attached, and it belongs to whoever is having it. Not something a
  // join code should do silently.
  if (p.team_id) throw new Error('already_on_a_team')

  const [{ n }] = await sql`
    select count(*)::int as n from participants
    where team_id = ${t.id} and status = 'active'`
  if (n >= maxSize) throw new Error('team_full')

  await sql`update participants set team_id = ${t.id}, updated_at = now() where id = ${p.id}`
  await log(sql, eventSlug, t.id, p.id, 'joined', 'join code', actor)
  return { team: t.code, name: t.name, participant: p.code }
}

/** The code to read out. Only ever shown to somebody already on the team. */
export async function joinCodeFor(teamCode, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [t] = await sql`select join_code from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  return t?.join_code || null
}

/** Move somebody onto a team. Handles the leave side too, so it is one call. */
export async function addMember(teamCode, participantCode, { reason = null, actor = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [t] = await sql`select id, code, name from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  const [p] = await sql`select id, code, team_id from participants
                        where event_slug = ${eventSlug} and code = ${participantCode}`
  if (!p) throw new Error(`no participant ${participantCode}`)
  if (p.team_id === t.id) return { unchanged: true, team: t.code }

  if (p.team_id) await log(sql, eventSlug, p.team_id, p.id, 'left', reason, actor)
  await sql`update participants set team_id = ${t.id}, updated_at = now() where id = ${p.id}`
  await log(sql, eventSlug, t.id, p.id, p.team_id ? 'moved' : 'joined', reason, actor)
  return { team: t.code, participant: p.code, movedFrom: p.team_id || null }
}

export async function removeMember(participantCode, { reason, actor = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  if (!reason) throw new Error('removing somebody from a team requires a reason')
  const [p] = await sql`select id, code, team_id from participants
                        where event_slug = ${eventSlug} and code = ${participantCode}`
  if (!p?.team_id) return { unchanged: true }
  await log(sql, eventSlug, p.team_id, p.id, 'left', reason, actor)
  await sql`update participants set team_id = null, updated_at = now() where id = ${p.id}`
  return { participant: p.code, removedFrom: p.team_id }
}

/**
 * Archive a team that is not taking part.
 *
 * Archived, never deleted. Its members keep their records and their history, and
 * a restore is one call — during one event, eighteen teams were archived on the
 * Saturday and one of them needed reinstating within the hour.
 *
 * Refuses if anybody on the team has arrived, because the cost of being wrong
 * is somebody standing at a desk with a dead badge. Pass force to override.
 */
export async function archive(teamCode, { reason, actor = null, force = false, presentCheck, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  if (!reason) throw new Error('archiving a team requires a reason')
  const [t] = await sql`select id, code, name from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)

  if (!force && presentCheck) {
    const present = await presentCheck(t.id)
    if (present?.length) {
      return { refused: true, reason: 'members have arrived', present }
    }
  }
  await sql`update teams set archived_at = now(), archived_reason = ${reason},
            status = 'withdrawn', updated_at = now() where id = ${t.id}`
  const members = await sql`select id, code from participants where team_id = ${t.id} and status = 'active'`
  for (const m of members) {
    await sql`update participants set status = 'withdrawn', updated_at = now() where id = ${m.id}`
    await log(sql, eventSlug, t.id, m.id, 'archived', reason, actor)
  }
  return { team: t.code, retired: members.length }
}

export async function restore(teamCode, { reason = 'restored', actor = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [t] = await sql`select id, code from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  await sql`update teams set archived_at = null, archived_reason = null,
            status = 'forming', updated_at = now() where id = ${t.id}`
  const members = await sql`select id from participants where team_id = ${t.id} and status = 'withdrawn'`
  for (const m of members) {
    await sql`update participants set status = 'active', updated_at = now() where id = ${m.id}`
    await log(sql, eventSlug, t.id, m.id, 'restored', reason, actor)
  }
  return { team: t.code, restored: members.length }
}

/** The teams actually taking part: not archived, not fixtures. */
export async function active({ validatedOnly = false, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select t.id, t.code, t.name, t.track, t.status, t.attributes,
           (select count(*)::int from participants p
            where p.team_id = t.id and p.status = 'active') as members
    from teams t
    where t.event_slug = ${eventSlug} and t.archived_at is null and t.is_fixture = false
      and (${validatedOnly} = false or t.status = 'validated')
    order by t.code`
}

export async function history(teamCode, { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select e.action, e.reason, e.actor, e.at, p.code as participant, p.name
    from team_events e
    left join participants p on p.id = e.participant_id
    join teams t on t.id = e.team_id
    where t.event_slug = ${eventSlug} and t.code = ${teamCode} order by e.at`
}
