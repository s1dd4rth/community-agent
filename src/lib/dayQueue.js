// The day app's offline queue: scans a phone has made and the server has not yet
// acknowledged, and the merge that puts them together with the server's history.
//
// Plain JS on purpose (no JSX, nothing browser-only at the top level) so the
// node test can load it with a stub `localStorage`.
//
// Every key is prefixed `ca_day_<event>_`, so two events on one phone (or one
// event after a reset) never share a queue. Call setEvent(slug) once, when the
// pass has been read; the functions below act on that event.
//
// A scan is queued locally first and only leaves the queue when the server's
// `stored.scans` names its id: a reply that is cut short or does not mention a
// scan leaves it queued, and the server is idempotent on the id, so sending
// again is always safe.

let event = ''
const key = (name) => `ca_day_${event}_${name}`

// An in-memory mirror of what was last written, per key. Storage is the source of truth while it
// works (another tab may have written to it); once a read or write of a key has failed, the mirror
// is what read() returns, so a scan queued on a phone whose storage is blocked or full is still
// there to send this session. It does not survive a reload: nothing can, with storage down.
const mirror = new Map()
const failed = new Set()
// A key whose storage could not be READ: what is in storage is unknown, so a write must not replace
// it (that would wipe earlier queued scans). Writes go to the mirror only; each read tries storage
// again and, once it answers, folds the mirror's items into what storage holds.
const blind = new Set()
const fromMirror = (k, fallback) => (mirror.has(k) ? structuredClone(mirror.get(k)) : fallback)
const read = (name, fallback) => {
  const k = key(name)
  if (failed.has(k) && !blind.has(k)) return fromMirror(k, fallback)
  let raw
  try { raw = globalThis.localStorage.getItem(k) } catch {
    failed.add(k)
    blind.add(k)
    return fromMirror(k, fallback)
  }
  {
    // A value that was read but is not JSON is garbage: treat it as empty; the next write heals it.
    let stored = fallback
    try { if (raw) stored = JSON.parse(raw) } catch { /* corrupt: empty */ }
    if (!blind.has(k)) return stored
    blind.delete(k)
    failed.delete(k)
    if (!Array.isArray(stored) || !mirror.has(k)) return stored
    const seen = new Set(stored.map((x) => JSON.stringify(x)))
    const merged = [...stored, ...mirror.get(k).filter((x) => !seen.has(JSON.stringify(x)))]
    write(name, merged)
    return merged
  }
}
const write = (name, value) => {
  const k = key(name)
  mirror.set(k, structuredClone(value))
  if (blind.has(k)) return
  try {
    globalThis.localStorage.setItem(k, JSON.stringify(value))
    failed.delete(k)
  } catch {
    failed.add(k) // storage full or blocked: read() answers from the mirror from now on
  }
}

const NAMES = ['scans', 'ratings', 'missed']

/**
 * Sets the event the queue acts on. Anything queued while the event was still unknown (a poster scan
 * made before this phone ever loaded /api/day) sits under the empty event; it moves to the real
 * event's queue here, merged by id, so it is neither lost nor left behind.
 */
export function setEvent(slug) {
  const next = String(slug || '')
  const from = event
  event = next
  if (from !== '' || next === '') return
  for (const name of NAMES) {
    event = ''
    const orphans = read(name, [])
    if (!orphans.length) continue
    const same = (a, b) => (name === 'ratings' ? a.session_key === b.session_key : a.id === b.id)
    event = next
    const have = read(name, [])
    write(name, [...have, ...orphans.filter((o) => !have.some((h) => same(h, o)))])
    event = ''
    write(name, [])
  }
  event = next
}

/** Sets the event from a hall code (CA1.<event>.<hall>.<in|out>.<sig>) if none is set yet. */
export function adoptEventFromCode(code) {
  const parts = String(code || '').split('.')
  if (event === '' && parts.length === 5 && parts[0] === 'CA1' && parts[1]) setEvent(parts[1])
}

/** A scan id the server accepts (/^[\w-]{8,64}$/): a UUID, or random hex where there is none. */
export function newScanId() {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID()
  const bytes = new Uint8Array(16)
  if (c?.getRandomValues) c.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Queues `{ id, code, at }` (`at` in ms). A second item with the same id is ignored. */
export function enqueue(item) {
  const q = read('scans', [])
  if (!q.some((s) => s.id === item.id)) q.push({ id: item.id, code: item.code, at: item.at })
  write('scans', q)
  return q
}

/**
 * Queues a rating `{ session_key, stars, tags, comment, rated_at }` (`rated_at` in ms). One per talk:
 * a newer rating for the same talk replaces the queued one.
 */
export function enqueueRating(r) {
  const q = read('ratings', []).filter((x) => x.session_key !== r.session_key)
  q.push({ session_key: r.session_key, stars: r.stars, tags: r.tags || [], comment: r.comment || '', rated_at: r.rated_at })
  write('ratings', q)
  return q
}

/**
 * Queues a missed-scan report `{ id, session, action, note }`. The id is made on the phone (newScanId)
 * and a second item with the same id is ignored, so a retry never reports twice.
 */
export function enqueueMissed(m) {
  const q = read('missed', [])
  if (!q.some((x) => x.id === m.id)) q.push({ id: m.id, session: m.session, action: m.action, note: m.note || '' })
  write('missed', q)
  return q
}

/** The pass's open reports as the server last gave them, so "waiting for the organisers" shows offline. */
export const saveServerReports = (reports) => write('server_reports', reports)
export const loadServerReports = () => read('server_reports', [])

/** The last ratings the server gave for this pass, so they show offline. */
export const saveServerRatings = (ratings) => write('server_ratings', ratings)
export const loadServerRatings = () => read('server_ratings', [])

/** What is waiting to be sent, in the shape the sync body takes. */
export function pending() {
  return { scans: read('scans', []), ratings: read('ratings', []), missed: read('missed', []) }
}

/** The number waiting, for "N waiting to send". */
export const pendingCount = () => {
  const p = pending()
  return p.scans.length + p.ratings.length + p.missed.length
}

/** Drops what the server acknowledged (`stored` from the sync reply). Anything not named stays queued. */
export function acknowledge(stored) {
  const done = (list) => new Set(list || [])
  const scans = done(stored?.scans)
  // A rating leaves the queue only if the server has it at least as new as the phone's, so a
  // re-rating made while the first was in flight stays queued. The server echoes { session_key, rated_at };
  // a null rated_at means drop it whatever its time.
  const acked = new Map((stored?.ratings || []).map((r) => [r.session_key, r.rated_at ?? null]))
  const missed = done(stored?.missed)
  write('scans', read('scans', []).filter((s) => !scans.has(s.id)))
  write('ratings', read('ratings', []).filter((r) => !(acked.has(r.session_key) && (acked.get(r.session_key) === null || !(r.rated_at > acked.get(r.session_key))))))
  write('missed', read('missed', []).filter((m) => !missed.has(m.id)))
}

/** The last full list the server gave, so the history shows offline. */
export const saveServerScans = (scans) => write('server', scans)
export const loadServerScans = () => read('server', [])

/**
 * The hall and action a queued scan will be recorded as, read off its code
 * (CA1.<event>.<hall>.<in|out>.<sig>). The signature is not checked here: the
 * server does that, and says so if the code is not real.
 */
export function readCode(code) {
  const parts = String(code || '').split('.')
  return parts.length === 5 && parts[0] === 'CA1' ? { hall_key: parts[2], action: parts[3] } : { hall_key: null, action: null }
}

/**
 * Local and server scans as one list: a union by id, oldest first. Where both
 * have a scan the server's wins (it knows the session and the note); a scan
 * only the phone has is marked `pending`; a scan only the server has (a phone
 * whose storage was cleared) is simply added.
 */
export function merge(local, server) {
  const byId = new Map()
  for (const s of local || []) byId.set(s.id, { ...readCode(s.code), ...s, pending: true })
  for (const s of server || []) byId.set(s.id, { ...s, pending: false })
  return [...byId.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
