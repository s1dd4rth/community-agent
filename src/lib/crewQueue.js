// The crew phone's offline queue for fallback pass scans.
//
// Plain JS (no JSX, nothing browser-only at the top level) so node can test it with a stub
// `localStorage`, as with dayQueue.js. A scan `{ id, pass, action, at }` is written here BEFORE it
// is sent and leaves the queue only when the server acknowledges that id; it is resent with the
// SAME id until then, and the server stores a retried id once. Keys are prefixed with the crew
// link's id, so two links on one phone do not share a queue.
let scope = ''
export const setScope = (id) => { scope = String(id || '') }
const KEY = () => `ca_crew_${scope}_queue`

// An in-memory mirror per scope. Storage is the source of truth while it works; once a read or a
// write has failed (private mode, full, blocked) read() answers from the mirror, so a queued scan
// is still there to send, and a sent one still leaves. Nothing survives a reload with storage down.
const mirror = {}
const failed = new Set()
const read = () => {
  const scope0 = scope
  if (failed.has(scope0)) return [...(mirror[scope0] || [])]
  try {
    const raw = globalThis.localStorage.getItem(KEY())
    const v = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? v : []
  } catch { failed.add(scope0); return [...(mirror[scope0] || [])] }
}
const write = (q) => {
  mirror[scope] = [...q]
  try { globalThis.localStorage.setItem(KEY(), JSON.stringify(q)); failed.delete(scope) } catch { failed.add(scope) }
}

/** Queues `{ id, pass, action, at }`. A second item with the same id is ignored. */
export function enqueue(item) {
  const q = read()
  if (!q.some((s) => s.id === item.id)) q.push({ id: item.id, pass: item.pass, action: item.action, at: item.at })
  write(q)
  return q
}

/** What is waiting, oldest first. */
export const pending = () => read()

/** The number waiting, for "N waiting to send". */
export const pendingCount = () => read().length

/** Drops one scan the server has answered for. Anything else stays queued. */
export function acknowledge(id) {
  write(read().filter((s) => s.id !== id))
}

/**
 * What to do with a scan after the server's reply (`error` is the reply's error code):
 *   done      stored: leave the queue
 *   bad-pass  the pass itself is refused (400, or 404 pass_not_found): leave the queue
 *   forbidden 403, this link cannot scan: leave the queue
 *   off       any other 404 (crew or check-in switched off, event gone): KEEP, an organiser can switch it back on
 *   revoked   401: KEEP
 *   retry     offline, timeout, 5xx: KEEP
 */
export function outcome(status, error) {
  if (status === 200) return 'done'
  if (status === 400 || (status === 404 && error === 'pass_not_found')) return 'bad-pass'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'off'
  if (status === 401) return 'revoked'
  return 'retry'
}

/** Whether the scan leaves the queue for this outcome. */
export const leaves = (o) => o === 'done' || o === 'bad-pass' || o === 'forbidden'
