// Offline-first scan queue for the badge scanner.
//
// Moved from the event site that ran on it, near enough unchanged: this queue
// carried 1,877 scans across 14 stations over two days, and the parts of it
// that look over-careful are the parts that earned it.
//
// A meal queue of 350 people cannot stall on venue wifi, so a scan is recorded
// locally first and uploaded whenever the network allows. Everything here is
// deliberately synchronous localStorage rather than IndexedDB: the payload is
// tiny, and a volunteer force-quitting the browser must not lose scans.

const QUEUE_KEY = 'ba_scan_queue'
const ROSTER_KEY = 'ba_scan_roster'
const SEEN_KEY = 'ba_scan_seen'

const read = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}
const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage full or blocked — the in-memory copy still works this session */
  }
}

export const getQueue = () => read(QUEUE_KEY, [])
export const setQueue = (q) => write(QUEUE_KEY, q)

export const getRoster = () => read(ROSTER_KEY, {})
export function setRoster(rows) {
  const map = {}
  for (const r of rows) map[String(r.c).toUpperCase()] = { name: r.n, team: r.t }
  write(ROSTER_KEY, map)
  return map
}

// Codes this device has already recorded for a given kind. Lets an OFFLINE
// scanner catch the same person coming round twice — the server's unique index
// still has the final say, this is just immediate feedback at the counter.
export const getSeen = () => read(SEEN_KEY, {})
export const seenKey = (code, kind) => `${String(code).toUpperCase()}|${kind}`
export function markSeen(code, kind, at = new Date().toISOString()) {
  const seen = getSeen()
  seen[seenKey(code, kind)] = at
  write(SEEN_KEY, seen)
  return seen
}

// Random enough to be unique per device without needing crypto.randomUUID,
// which is missing on older Android WebViews.
export function newScanId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function enqueue(scan) {
  const q = getQueue()
  q.push(scan)
  setQueue(q)
  return q
}

// Drops the scans the server has now accounted for. Anything it did NOT return
// a verdict on stays queued — a partial response must never silently lose a
// scan, because the person is already eating.
export function resolveQueue(results) {
  const done = new Set(
    results.filter((r) => r.client_scan_id).map((r) => r.client_scan_id),
  )
  const remaining = getQueue().filter((s) => !done.has(s.client_scan_id))
  setQueue(remaining)
  return remaining
}

// STATUS_TEXT and STATUS_TONE used to live here. They do not any more.
//
// The server publishes the vocabulary at /api/scan/config, and the same strings
// are used by the API when it rejects a scan. Keeping a second copy in the
// client is how the counter and the server end up disagreeing about what
// "duplicate" means, and the volunteer is the one holding the disagreement.
//
// Tone is still decided here, because it is presentation rather than meaning —
// see toneFor().

/**
 * How a status should look. Everything unknown is treated as a refusal.
 *
 * `served_no_consent` is amber rather than red on purpose: the scan WAS
 * recorded and the person has their food. The colour asks the volunteer to
 * fetch somebody, not to refuse anybody. NOTHING here is allowed to read as
 * "turn them away" — a person at a counter cannot adjudicate whether somebody
 * was wrongly withdrawn.
 */
export const toneFor = (status) => {
  if (status === 'recorded') return 'ok'
  if (status === 'queued' || status === 'served_no_consent') return 'warn'
  return 'bad'
}
