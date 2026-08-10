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
import { nextTeamCode } from './codes.js'

const log = (sql, teamId, participantId, action, reason, actor) =>
  sql`insert into team_events (team_id, participant_id, action, reason, actor)
      values (${teamId}, ${participantId}, ${action}, ${reason || null}, ${actor || null})`

export async function create({ name, track = null, isFixture = false, actor = null }) {
  const sql = db()
  if (!name?.trim()) throw new Error('a team needs a name')
  const code = await nextTeamCode()
  const [t] = await sql`
    insert into teams (code, name, track, is_fixture)
    values (${code}, ${name.trim()}, ${track}, ${isFixture})
    returning id, code, name, track, status`
  await log(sql, t.id, null, 'created', null, actor)
  return t
}

/** Move somebody onto a team. Handles the leave side too, so it is one call. */
export async function addMember(teamCode, participantCode, { reason = null, actor = null } = {}) {
  const sql = db()
  const [t] = await sql`select id, code, name from teams where code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  const [p] = await sql`select id, code, team_id from participants where code = ${participantCode}`
  if (!p) throw new Error(`no participant ${participantCode}`)
  if (p.team_id === t.id) return { unchanged: true, team: t.code }

  if (p.team_id) await log(sql, p.team_id, p.id, 'left', reason, actor)
  await sql`update participants set team_id = ${t.id}, updated_at = now() where id = ${p.id}`
  await log(sql, t.id, p.id, p.team_id ? 'moved' : 'joined', reason, actor)
  return { team: t.code, participant: p.code, movedFrom: p.team_id || null }
}

export async function removeMember(participantCode, { reason, actor = null } = {}) {
  const sql = db()
  if (!reason) throw new Error('removing somebody from a team requires a reason')
  const [p] = await sql`select id, code, team_id from participants where code = ${participantCode}`
  if (!p?.team_id) return { unchanged: true }
  await log(sql, p.team_id, p.id, 'left', reason, actor)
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
export async function archive(teamCode, { reason, actor = null, force = false, presentCheck } = {}) {
  const sql = db()
  if (!reason) throw new Error('archiving a team requires a reason')
  const [t] = await sql`select id, code, name from teams where code = ${teamCode}`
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
    await log(sql, t.id, m.id, 'archived', reason, actor)
  }
  return { team: t.code, retired: members.length }
}

export async function restore(teamCode, { reason = 'restored', actor = null } = {}) {
  const sql = db()
  const [t] = await sql`select id, code from teams where code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  await sql`update teams set archived_at = null, archived_reason = null,
            status = 'forming', updated_at = now() where id = ${t.id}`
  const members = await sql`select id from participants where team_id = ${t.id} and status = 'withdrawn'`
  for (const m of members) {
    await sql`update participants set status = 'active', updated_at = now() where id = ${m.id}`
    await log(sql, t.id, m.id, 'restored', reason, actor)
  }
  return { team: t.code, restored: members.length }
}

/** The teams actually taking part: not archived, not fixtures. */
export async function active({ validatedOnly = false } = {}) {
  const sql = db()
  return sql`
    select t.id, t.code, t.name, t.track, t.status, t.attributes,
           (select count(*)::int from participants p
            where p.team_id = t.id and p.status = 'active') as members
    from teams t
    where t.archived_at is null and t.is_fixture = false
      and (${validatedOnly} = false or t.status = 'validated')
    order by t.code`
}

export async function history(teamCode) {
  const sql = db()
  return sql`
    select e.action, e.reason, e.actor, e.at, p.code as participant, p.name
    from team_events e
    left join participants p on p.id = e.participant_id
    join teams t on t.id = e.team_id
    where t.code = ${teamCode} order by e.at`
}
