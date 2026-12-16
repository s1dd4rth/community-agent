// Repo provisioning, tied to the review outcome.
//
// A repository is created when a team is VALIDATED, not when it registers.
// Creating one per registration means hundreds of empty repos for teams that
// never submit, and invitations that expire before the event.
import { db } from './../db.js'
import * as github from './github.js'
import { requireEventSlug } from '../events.js'

export async function provision(teamCode, { org, token, isPrivate = true, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [t] = await sql`select id, code, name, track, status from teams
                        where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  if (t.status !== 'validated') return { skipped: true, reason: `team is "${t.status}", not validated` }

  const [have] = await sql`select full_name, url from repos where team_id = ${t.id}`
  if (have) return { existed: true, ...have }

  const r = await github.createRepo(t, { org, token, private: isPrivate })
  await sql`insert into repos (event_slug, team_id, provider, full_name, url)
            values (${eventSlug}, ${t.id}, 'github', ${r.full_name}, ${r.url})
            on conflict (team_id) do nothing`
  return r
}

export async function inviteMembers(teamCode, { token, handleOf, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [t] = await sql`select id from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  const [repo] = await sql`select full_name from repos where team_id = ${t.id}`
  if (!repo) return { skipped: true, reason: 'no repository yet' }

  const members = await sql`select id, code, name, attributes from participants
                            where team_id = ${t.id} and status = 'active'`
  const out = []
  for (const m of members) {
    const handle = handleOf ? handleOf(m) : m.attributes?.github
    if (!handle) { out.push({ participant: m.code, state: 'missing' }); continue }
    const res = await github.invite(repo.full_name, handle, { token })
    await sql`insert into repo_access (team_id, participant_id, handle, state)
              values (${t.id}, ${m.id}, ${handle}, ${res.state})
              on conflict (team_id, lower(handle))
              do update set state = excluded.state, checked_at = now()`
    out.push({ participant: m.code, handle, ...res })
  }
  return { repo: repo.full_name, results: out }
}

export async function auditAccess(teamCode, { token, handleOf, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const [t] = await sql`select id from teams where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) throw new Error(`no team ${teamCode}`)
  const [repo] = await sql`select full_name from repos where team_id = ${t.id}`
  if (!repo) return { state: 'no_repo' }
  const members = await sql`select code, name, attributes from participants
                            where team_id = ${t.id} and status = 'active'`
  const handles = members.map((m) => (handleOf ? handleOf(m) : m.attributes?.github) || '')
  const rows = await github.audit(repo.full_name, handles, { token })
  return { repo: repo.full_name, members: members.map((m, i) => ({ ...rows[i], participant: m.code, name: m.name })) }
}
