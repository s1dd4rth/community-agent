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

const read = () => {
  try {
    const raw = globalThis.localStorage.getItem(KEY())
    const v = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? v : []
  } catch { return [] }
}
const write = (q) => {
  try { globalThis.localStorage.setItem(KEY(), JSON.stringify(q)) } catch { /* in-memory copy still works */ }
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
 * How a send's reply should be handled: `done` leaves the queue (stored, or a pass the server
 * will never accept), `retry` stays queued (offline, 5xx, 401 shows its own message).
 */
export function outcome(status) {
  if (status === 200) return 'done'
  if (status === 400 || status === 404) return 'done'
  return 'retry'
}
