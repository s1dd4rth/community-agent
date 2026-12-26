// A repository per team, created when the team is validated.
//
// Three things learned the hard way, all encoded here:
//
//   A private repo returns 404 to a non-collaborator, not 403. Teams read that
//   as "the repo does not exist" and conclude we never made it. The only
//   reliable accept route is <repo>/invitations, and the message has to say so.
//
//   Invitations expire after seven days. Repos created a week before the event
//   had silently dead invitations by the morning, and the audit could not tell
//   an expired invite from one nobody had opened.
//
//   Auditing must never re-invite. A diagnostic that sends mail is a diagnostic
//   nobody dares run — the first version would have fired 400 duplicate
//   notifications on a single pass.
const API = 'https://api.github.com'

async function gh(path, token, { method = 'GET', body } = {}) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'community-agent',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (r.status === 404) return { notFound: true }
  if (r.status === 204) return { ok: true }
  const data = await r.json().catch(() => null)
  if (!r.ok) return { error: `${r.status} ${JSON.stringify(data).slice(0, 160)}` }
  return { data }
}

/** Slug from track + code + name, so a repo list sorts usefully by track. */
export const repoName = (team) =>
  [team.track || 'team', team.code.toLowerCase(), team.name]
    .join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90)

export async function createRepo(team, { org, token, private: isPrivate = true, description }) {
  const name = repoName(team)
  const existing = await gh(`/repos/${org}/${name}`, token)
  if (existing.data) return { existed: true, full_name: existing.data.full_name, url: existing.data.html_url }
  const r = await gh(`/orgs/${org}/repos`, token, {
    method: 'POST',
    body: { name, private: isPrivate, description: description || `${team.name} — ${team.code}`, auto_init: true },
  })
  if (r.error) throw new Error(`could not create ${name}: ${r.error}`)
  return { created: true, full_name: r.data.full_name, url: r.data.html_url }
}

export async function invite(fullName, handle, { token, permission = 'push' }) {
  const r = await gh(`/repos/${fullName}/collaborators/${handle}`, token,
    { method: 'PUT', body: { permission } })
  if (r.error) return { state: 'failed', detail: r.error }
  // 204 means already a collaborator; a body means an invitation was created.
  return { state: r.ok ? 'accepted' : 'invited' }
}

/**
 * Read access state. Never writes — see the note at the top.
 * Returns one row per handle: accepted, invited (with age), or missing.
 */
export async function audit(fullName, handles, { token }) {
  const collabs = await gh(`/repos/${fullName}/collaborators?per_page=100`, token)
  const invites = await gh(`/repos/${fullName}/invitations?per_page=100`, token)
  const accepted = new Set((collabs.data || []).map((c) => c.login.toLowerCase()))
  const pending = new Map((invites.data || []).map((i) => [i.invitee?.login?.toLowerCase(), i.created_at]))

  return handles.map((h) => {
    const k = String(h || '').toLowerCase()
    if (!k) return { handle: h, state: 'missing' }
    if (accepted.has(k)) return { handle: h, state: 'accepted' }
    if (pending.has(k)) {
      const days = (Date.now() - Date.parse(pending.get(k))) / 86400000
      // Seven days is GitHub's expiry. An invitation older than that is dead
      // and looks identical to one nobody has opened.
      return { handle: h, state: days >= 7 ? 'expired' : 'invited', ageDays: Math.floor(days) }
    }
    return { handle: h, state: 'not_invited' }
  })
}
