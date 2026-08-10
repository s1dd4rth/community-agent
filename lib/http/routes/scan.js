// The scanning endpoints — the only ones a volunteer's phone talks to.
import { get, post, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { recordScans, lookup, GUIDANCE, STATUS } from '../../scanning.js'
import { db } from '../../db.js'
import { loadConfig } from '../../config.js'

const deny = () => json({ ok: false, error: 'unauthorized' }, 401)

// What this station is and what it may record, so the scanner can label itself
// and show only the buttons it is allowed to press.
get('/api/scan/config', async (req) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const config = await loadConfig()
  const allowed = who.station?.allowed_kinds?.length ? who.station.allowed_kinds : null
  return json({
    ok: true,
    station: who.name,
    event: config.event.name,
    kinds: (config.scanKinds || [])
      .filter((k) => !allowed || allowed.includes(k.id))
      .map((k) => ({ id: k.id, label: k.label, group: k.group })),
    statusText: STATUS,
    guidance: GUIDANCE,
  })
})

// Badge lost, code forgotten — find them by name rather than turning them away.
get('/api/scan/search', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const q = (url.searchParams.get('q') || '').trim()
  if (q.length < 2) return json({ ok: true, results: [] })
  const sql = db()
  const term = `%${q.toLowerCase()}%`
  const results = await sql`
    select p.code, p.name, t.name as team_name
    from participants p left join teams t on t.id = p.team_id
    where lower(p.name) like ${term} or lower(p.code) like ${term} or lower(p.email) like ${term}
    order by p.name limit 8`
  return json({ ok: true, results })
})

// Look somebody up without recording anything.
get('/api/scan/lookup', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const person = await lookup(url.searchParams.get('c') || '')
  return person ? json({ ok: true, person }) : json({ ok: false, error: 'unknown_code' }, 404)
})

// Record a batch. Takes an array because the scanner is offline-first: it
// queues locally and uploads whenever connectivity returns, which may be many
// at once and may repeat a batch already sent.
post('/api/scan', async (req) => {
  const who = await principal(req)
  if (!requireKind(who, 'station', 'admin')) return deny()
  const body = await req.json().catch(() => ({}))
  const items = Array.isArray(body.scans) ? body.scans : []
  if (!items.length) return json({ ok: false, error: 'no_scans' }, 400)
  if (items.length > 200) return json({ ok: false, error: 'batch_too_large' }, 400)
  const station = who.station || { name: who.name, allowed_kinds: [] }
  const results = await recordScans(station, items)
  return json({ ok: true, results })
})
