// The roster over HTTP: registrations and teams.
//
// These modules have existed and been tested since the platform was written and
// have never been reachable. `lib/registrations.js` can record a sign-up;
// nothing could call it. That is the gap this file closes — no new logic, just
// a surface.
//
// ONE ROUTE HERE IS PUBLIC AND THE REST ARE ADMIN, and the split is deliberate.
// Registering is a thing a stranger does; everything else is a thing an
// organiser does to somebody else's record, and the platform has exactly three
// credential kinds — admin, station, judge. There is no team-scoped credential,
// so a participant cannot yet be given the ability to edit their own team. That
// is a real gap and it is named in docs/MIGRATION.md rather than papered over
// with a route that trusts a team code.
import { get, post, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { record, existing, importPending, proposedTeams } from '../../registrations.js'
import { loadSiteConfig } from '../../config.js'
import { pickEvent } from '../../events.js'
import { readSite } from '../../site.js'
import { checkEmail } from '../../email-check.js'
import { refusal, eventFrom } from '../event.js'
import { create, addMember, removeMember, archive, restore, active, history } from '../../teams.js'

const denied = () => json({ ok: false, error: 'unauthorized' }, 401)
const admin = async (req) => requireKind(await principal(req), 'admin')

/**
 * Public. Anyone may register; that is what registration is.
 *
 * IDEMPOTENT HERE, NOT IN record(). An earlier version of this comment said
 * "`record` is idempotent on email", and it is not: its `on conflict` clause
 * keys on external_id, a public form has no external id, and Postgres treats
 * NULLs in a unique index as distinct — so two clicks landed two rows. The log
 * is deliberately append-only and should stay that way, so the check belongs
 * here, at the place an impatient person actually retries.
 *
 * A second submission is answered `already: true` with the FIRST registration,
 * not an error. Somebody who clicks twice has not done anything wrong and must
 * not be told they have.
 *
 * Everything the form collected beyond name and address goes into `payload`
 * unmodified — the log is what the form gave us, and it is never rewritten.
 */
post('/api/register', async (req) => {
  const b = await req.json().catch(() => ({}))
  const email = String(b.email || '').trim()
  const name = String(b.name || '').trim()
  // Refuse rather than record a blank. A registration with no address is a row
  // nobody can ever contact, and it will be found weeks later by somebody
  // trying to work out who it belongs to.
  if (!email || !name) {
    return json({ ok: false, error: 'name_and_email_required' }, 400)
  }

  // Which event. Named in the body, or — when it names none — the only event
  // taking registrations. Anything else is refused with the slugs to choose
  // from: a registration under no event is a row no count includes and no
  // confirmation describes, and a typo'd slug records real people under an
  // event that does not exist, found on the day, by them, at a door where
  // nobody has their name.
  const asked = String(b.event || b.eventSlug || '').trim().toLowerCase()
  let picked
  try {
    picked = pickEvent((await loadSiteConfig()) || {}, asked, 'registration')
  } catch {
    // An events list that does not validate takes no registrations at all.
    picked = { error: 'event_required', events: [] }
  }
  if (picked.error === 'not_found') return refusal(picked)
  if (picked.error) {
    return json({ ok: false, error: picked.error, events: picked.events, ...(asked ? { detail: asked } : {}) }, 400)
  }
  const eventSlug = picked.slug

  // A likely typo is asked about once, not silently fixed and not blocked: the
  // person confirms what they typed with `confirmEmail: true`.
  // The same list the server-rendered form measures against: the organiser's
  // site.emailDomains when set, the built-in default otherwise. An empty array
  // from readSite() means unset, not "suggest nothing".
  const { site } = readSite((await loadSiteConfig()) || {})
  const checked = checkEmail(email, site.emailDomains?.length ? { domains: site.emailDomains } : {})
  if (checked.reason === 'typo' && b.confirmEmail !== true) {
    return json({ ok: false, error: 'email_typo', suggestion: checked.suggestion }, 422)
  }

  const already = await existing({ email, eventSlug })
  if (already) return json({ ok: true, already: true, registration: already })

  // NO externalId FROM A STRANGER. That column is the import's key ("ticket9:
  // <event>:<order>"), and a public body that could set it could claim a real
  // buyer's ticket number first, so the buyer's own row was then skipped as
  // already imported. A site sign-up has no external id; anything sent is ignored.
  const { payload = {} } = b
  return json({
    ok: true,
    already: false,
    registration: await record({ email, name, externalId: null, eventSlug, payload }),
  })
}, { feature: 'registration' })

// Every route below is for one event: `?event=` on a GET, `event` in a POST
// body, or the only event with teams switched on.
get('/api/teams', async (req) => {
  if (!await admin(req)) return denied()
  const url = new URL(req.url)
  const e = await eventFrom(url, null, 'teams')
  if (e.response) return e.response
  const validatedOnly = url.searchParams.get('validated') === '1'
  return json({ ok: true, teams: await active({ validatedOnly, eventSlug: e.slug }) })
}, { feature: 'teams' })

post('/api/teams', async (req) => {
  if (!await admin(req)) return denied()
  const b = await req.json().catch(() => ({}))
  const e = await eventFrom(null, b, 'teams')
  if (e.response) return e.response
  if (!String(b.name || '').trim()) return json({ ok: false, error: 'name_required' }, 400)
  return json({ ok: true, team: await create({ name: b.name, track: b.track ?? null, actor: 'api', eventSlug: e.slug }) })
}, { feature: 'teams' })

get('/api/teams/history', async (req) => {
  if (!await admin(req)) return denied()
  const url = new URL(req.url)
  const e = await eventFrom(url, null, 'teams')
  if (e.response) return e.response
  const code = url.searchParams.get('code')
  if (!code) return json({ ok: false, error: 'code_required' }, 400)
  return json({ ok: true, history: await history(code, { eventSlug: e.slug }) })
}, { feature: 'teams' })

/**
 * Membership, both directions, in one place.
 *
 * `reason` is required to remove somebody and is stored. "Why is she on that
 * team?" is asked more often than anyone expects, and usually while somebody is
 * upset — an unexplained removal is the version of that conversation with no
 * answer in it.
 */
post('/api/teams/members', async (req) => {
  if (!await admin(req)) return denied()
  const b = await req.json().catch(() => ({}))
  const e = await eventFrom(null, b, 'teams')
  if (e.response) return e.response
  const eventSlug = e.slug
  const participant = String(b.participant || '').trim()
  if (!participant) return json({ ok: false, error: 'participant_required' }, 400)

  if (b.action === 'remove') {
    if (!String(b.reason || '').trim()) return json({ ok: false, error: 'reason_required' }, 400)
    return json({ ok: true, ...await removeMember(participant, { reason: b.reason, actor: 'api', eventSlug }) })
  }
  const team = String(b.team || '').trim()
  if (!team) return json({ ok: false, error: 'team_required' }, 400)
  return json({ ok: true, ...await addMember(team, participant, { reason: b.reason ?? null, actor: 'api', eventSlug }) })
}, { feature: 'teams' })

/**
 * Archive and restore.
 *
 * Archiving refuses by default if anybody on the team has been scanned in, and
 * `force` is the only way past it. Three teams were closed at one event on the
 * inference that one absent member meant an absent team; all three were wrong,
 * one of them for a team dealing with a medical emergency. The check is the
 * whole point of the endpoint, so it is opt-out and noisy rather than silent.
 */
post('/api/teams/archive', async (req) => {
  if (!await admin(req)) return denied()
  const b = await req.json().catch(() => ({}))
  const e = await eventFrom(null, b, 'teams')
  if (e.response) return e.response
  const eventSlug = e.slug
  const code = String(b.code || '').trim()
  if (!code) return json({ ok: false, error: 'code_required' }, 400)
  if (b.action === 'restore') return json({ ok: true, ...await restore(code, { actor: 'api', eventSlug }) })
  if (!String(b.reason || '').trim()) return json({ ok: false, error: 'reason_required' }, 400)
  return json({ ok: true, ...await archive(code, { reason: b.reason, actor: 'api', force: b.force === true, eventSlug }) })
}, { feature: 'teams' })

// Registrations that have not yet become participants, and the teams the form
// answers imply. Read-only: turning one into the other is the import below.
//
// Keyed on `teams` rather than `import`: what comes out the other side is
// participants, and they belong to an event that has teams.
get('/api/registrations/pending', async (req) => {
  if (!await admin(req)) return denied()
  const e = await eventFrom(new URL(req.url), null, 'teams')
  if (e.response) return e.response
  return json({ ok: true, teams: await proposedTeams({ eventSlug: e.slug }) })
}, { feature: 'teams' })

// Turns pending registrations into participants, minting a code for each.
//
// There is no dry run — importPending has no such option, and pretending
// otherwise in the route would be worse than not offering it. `limit` is the
// safety valve: import a handful, look at them, then do the rest.
post('/api/registrations/import', async (req) => {
  if (!await admin(req)) return denied()
  const b = await req.json().catch(() => ({}))
  const e = await eventFrom(null, b, 'teams')
  if (e.response) return e.response
  const limit = Number.isFinite(b.limit) ? Math.max(1, Math.min(500, b.limit)) : 500
  const opts = { limit, eventSlug: e.slug, ...(b.codePrefix ? { codePrefix: String(b.codePrefix) } : {}) }
  return json({ ok: true, ...await importPending(opts) })
}, { feature: 'teams' })
