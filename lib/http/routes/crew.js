// The crew app's API: hall managers press Start and End, scan a pass as a fallback, and the
// control role sees which halls need a look.
//
// The credential is the crew link, `Authorization: Bearer <id>.<sig>` (lib/crew.js). A revoked or
// unknown link is 401. The event and the hall are the link's own, never read from the body: a hall
// link cannot start another hall's session (403), and the control role reads but cannot write.
//
// A fallback scan is for an attendee whose phone cannot scan the hall poster: the crew scans the
// attendee's pass. It is recorded with via 'crew' in the link's hall only (any `code` is never read
// here). It is NEVER refused for its timing; the reply carries a `warning`, in words, when the mode
// looks wrong (OUT before the talk has started, IN well after it ended), so the crew can correct it.
import { get, post, json } from '../router.js'
import { loadSiteConfig } from '../../config.js'
import { resolveModules } from '../../features.js'
import { listAgenda } from '../../agenda.js'
import { hallsToCheck, CLOCK_SLACK_MS } from '../../day.js'
import { passValid, passFor, readPass } from '../../checkin.js'
import { recordScans, liveMap, setLive } from '../../talks.js'
import { db } from '../../db.js'
import { listOpen, decide } from '../../missed.js'
import { linkFor, logWrite, hallSession, modeWarning, countsFor, checkRows } from '../../crew.js'

const denied = () => json({ ok: false, error: 'unauthorized' }, 401)
const forbidden = () => json({ ok: false, error: 'forbidden' }, 403)
const notFound = () => json({ ok: false, error: 'not_found' }, 404)
const bad = (error) => json({ ok: false, error }, 400)
const toMs = (v) => (v == null ? null : new Date(v).getTime())

async function linkOf(req) {
  const m = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)
  return m ? linkFor(m[1].trim()) : null
}

// The link's event, if it still has the crew feature on (from the config as it is now).
async function crewEvent(slug) {
  const config = await loadSiteConfig()
  const raw = (config?.events || []).find((e) => e.slug === slug)
  if (!raw) return null
  try {
    const modules = resolveModules(raw.type || 'meetup', raw.modules)
    if (!modules.crew) return null
    return { slug, title: raw.title || slug, timezone: raw.timezone ?? config.timezone ?? 'UTC', scansOn: Boolean(modules.talkCheckin), missedOn: Boolean(modules.missedScans && modules.talkCheckin) }
  } catch { return null }
}

// The agenda in epoch ms, the day.js shape.
async function agendaMs(slug) {
  const { halls, sessions } = await listAgenda(slug)
  return {
    halls: halls.map((h) => ({ key: h.key, name: h.name, place: h.place ?? null })),
    sessions: sessions.map((s) => ({ key: s.key, hall_key: s.hall_key, title: s.title, kind: s.kind, countable: s.countable, starts_at: toMs(s.starts_at), ends_at: toMs(s.ends_at) })),
  }
}

// The link and its event, or the response to give instead.
async function enter(req, { write = false } = {}) {
  const link = await linkOf(req)
  if (!link) return { res: denied() }
  const event = await crewEvent(link.event_slug)
  if (!event) return { res: notFound() }
  if (write && link.role !== 'hall') return { res: forbidden() }
  return { link, event }
}

get('/api/crew', async (req) => {
  const { link, event, res } = await enter(req)
  if (res) return res
  const now = Date.now()
  const all = await agendaMs(event.slug)
  const own = link.role === 'hall'
  const halls = own ? all.halls.filter((h) => h.key === link.scope) : all.halls
  const sessions = own ? all.sessions.filter((s) => s.hall_key === link.scope) : all.sessions
  const liveAll = event.scansOn ? await liveMap(event.slug) : {}
  const keys = new Set(sessions.map((x) => x.key))
  const live = Object.fromEntries(Object.entries(liveAll).filter(([k]) => !own || keys.has(k)))
  const counts = await countsFor(event.slug, sessions.map((s) => s.key), { scansOn: event.scansOn })
  const current = own ? hallSession(sessions, live, link.scope, now)?.key ?? null : null
  return json({
    ok: true, role: link.role, scope: link.scope, label: link.label,
    event: { slug: event.slug, title: event.title, timezone: event.timezone },
    scansOn: event.scansOn,
    halls, sessions, live, counts, current, now,
  })
}, { feature: 'crew' })

post('/api/crew/live', async (req) => {
  const { link, event, res } = await enter(req, { write: true })
  if (res) return res
  if (!event.scansOn) return notFound()
  const body = await req.json().catch(() => null)
  const key = body?.session
  if (typeof key !== 'string' || !['start', 'end'].includes(body?.action)) return bad('bad_request')
  const session = (await agendaMs(event.slug)).sessions.find((s) => s.key === key)
  if (!session) return notFound()
  if (session.hall_key !== link.scope) return forbidden()
  const row = await setLive(event.slug, key, { [body.action]: true }, `crew:${link.id}`)
  await logWrite(link, body.action, { session: key, action: body.action })
  return json({ ok: true, live: { started_at: row.started_at, ended_at: row.ended_at } })
}, { feature: 'crew' })

post('/api/crew/scan', async (req) => {
  const { link, event, res } = await enter(req, { write: true })
  if (res) return res
  if (!event.scansOn) return notFound()
  const body = await req.json().catch(() => null)
  const id = body?.id
  const action = body?.action
  if (typeof id !== 'string' || !['in', 'out'].includes(action)) return bad('bad_request')
  const pass = readPass(body?.pass) || (() => {
    const text = String(body?.pass || '').trim()
    const dot = text.indexOf('.')
    return dot > 0 ? { r: text.slice(0, dot), s: text.slice(dot + 1) } : null
  })()
  if (!pass || !passValid(pass.r, pass.s)) return bad('bad_pass')
  const reg = await passFor(pass.r)
  const passNotFound = () => json({ ok: false, error: 'pass_not_found' }, 404)
  if (!reg || reg.event_slug !== event.slug) return passNotFound()
  const status = (await db()`select status from registrations where id = ${reg.id}`)[0]?.status
  if (status !== 'confirmed') return passNotFound()

  const now = Date.now()
  const asked = Number(body?.at)
  const at = Number.isFinite(asked) ? Math.min(asked, now + CLOCK_SLACK_MS) : now
  const seen = (await db()`select 1 from talk_scans where id = ${id}`).length > 0
  // `code` is dropped on purpose: a crew link scans its own hall, whatever a carried item says.
  const { results } = await recordScans({ id: reg.id, event_slug: event.slug }, [{ id, action, at }], { via: 'crew', trustedHall: link.scope, now })
  const r = results[0] || { id, session_key: null, note: 'malformed' }

  const { sessions } = await agendaMs(event.slug)
  const live = await liveMap(event.slug)
  // The warning reads the session the scan was actually stored under, so it never disagrees with the record.
  const warning = modeWarning(sessions.find((x) => x.key === r.session_key) || null, live, action, at)
  if (!seen && !['malformed', 'id_taken', 'unknown_hall', 'limit'].includes(r.note)) {
    await logWrite(link, 'scan', { session: r.session_key, action, registration_id: reg.id, scan: id })
  }
  return json({ ok: true, id, session_key: r.session_key, note: r.note, warning, name: reg.name || null })
}, { feature: 'crew' })

get('/api/crew/check', async (req) => {
  const { link, event, res } = await enter(req)
  if (res) return res
  if (link.role !== 'control') return forbidden()
  const now = Date.now()
  if (!event.scansOn) return json({ ok: true, now, halls: [], note: 'talk check-in is off' })
  const { halls, sessions } = await agendaMs(event.slug)
  const live = await liveMap(event.slug)
  return json({ ok: true, now, halls: checkRows(hallsToCheck(halls, sessions, live, now), now) })
}, { feature: 'crew' })

// Missed-scan reports: the control role reads the open ones (talk, hall, direction, the attendee's
// note; no names) and decides each on its own. A hall link cannot (403). The log line carries the
// report id and the decision only, and a repeat press writes none.
get('/api/crew/missed', async (req) => {
  const { link, event, res } = await enter(req)
  if (res) return res
  if (link.role !== 'control') return forbidden()
  if (!event.missedOn) return notFound()
  return json({ ok: true, ...(await listOpen(event.slug)) })
}, { feature: 'missedScans' })

post('/api/crew/missed', async (req) => {
  const { link, event, res } = await enter(req)
  if (res) return res
  if (link.role !== 'control') return forbidden()
  if (!event.missedOn) return notFound()
  const body = await req.json().catch(() => null)
  if (typeof body?.id !== 'string' || !['accepted', 'declined'].includes(body?.decision)) return bad('bad_request')
  let out
  try { out = await decide(body.id, body.decision, `crew:${link.id}`, { eventSlug: event.slug }) } catch (e) {
    if (e.code === 'no_session') return json({ ok: false, error: 'no_session' }, 409)
    throw e
  }
  if (!out) return notFound()
  if (out.first) await logWrite(link, 'missed', { missed_id: out.id, decision: out.decision })
  return json({ ok: true, ...out, ...(await listOpen(event.slug)) })
}, { feature: 'missedScans' })
