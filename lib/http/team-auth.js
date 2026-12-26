// A participant acting for their own team.
//
// The fourth credential, and the first one that is not a bearer token. It is
// deliberately NOT part of principal(): that function answers "which member of
// staff is this?", and every route built on it assumes the answer is staff. A
// participant link resolving through the same function would eventually be
// accepted somewhere that only ever expected an admin, because requireKind()
// checks the kind you remembered to name and nothing warns about the one you
// forgot. Two separate doors, so a mistake in one cannot open the other.
//
// WHY THE LINK IS PER PERSON RATHER THAN PER TEAM. A single team link is one
// string shared by five people, and it has no answer to "who changed this?" —
// proposals.submitted_by would record the team that already owns the row. It
// also cannot be taken back from one person: if somebody leaves the team, or is
// withdrawn, the only remedy is to re-issue to everybody. Per person costs
// nothing, because every participant already has a code, and gives attribution
// and revocation for free.
//
// WHAT IT IS NOT. It is not the badge signature. Those are different scopes on
// purpose — see badges.js. A badge is public by design and spends the weekend
// face up on a table; the ability to rewrite the thing your team is judged on
// should not be photographable.
import { verifyScoped } from '../badges.js'
import { db } from '../db.js'

/**
 * Resolve `?c=…&s=…` to the participant and the team they may act for.
 *
 * Returns null for anything that fails, and a { reason } for the cases a person
 * can act on. The distinction matters: "your link is wrong" and "you are not on
 * a team yet" send somebody to two different places, and a page that cannot
 * tell them apart sends everyone to the wrong one.
 *
 * @returns {Promise<null | {reason: string} | {participant, team}>}
 */
export async function teamPrincipal(url) {
  const code = (url.searchParams.get('c') || '').trim()
  const sig = (url.searchParams.get('s') || '').trim()
  if (!code || !sig) return null
  if (!verifyScoped('team', code, sig)) return null

  const sql = db()
  // The participant carries their event, and everything a team does through
  // this link happens in it. The platform never mints a participant code twice
  // (codes.js), but an import may bring one that exists at two events — and a
  // signature over the code alone cannot say which person it was sent to. Then
  // the link must say (?event=), or it opens nothing.
  const asked = (url.searchParams.get('event') || '').trim().toLowerCase()
  const rows = asked
    ? await sql`select id, code, name, email, status, team_id, event_slug from participants
                where code = ${code} and event_slug = ${asked}`
    : await sql`select id, code, name, email, status, team_id, event_slug from participants
                where code = ${code}`
  if (rows.length !== 1) return null
  const [p] = rows

  // A withdrawn participant holds a link that still verifies — the signature is
  // a fact about the code, not about their standing. This is the only place
  // that standing is checked, so it is checked before anything else can use it.
  if (p.status !== 'active') return { reason: 'inactive' }

  // The participant comes back even when there is no team. Somebody with no
  // team is precisely who needs to create or join one, and a resolver that
  // withholds their identity in that state forces the join route to re-verify
  // the signature itself — which is how two different answers to "who is this?"
  // end up in one codebase.
  if (!p.team_id) return { reason: 'no_team', participant: p }

  const [t] = await sql`select id, code, name, status, join_code from teams where id = ${p.team_id}`
  if (!t) return { reason: 'no_team', participant: p }
  if (t.status === 'archived') return { reason: 'archived', participant: p }

  return { participant: p, team: t }
}
