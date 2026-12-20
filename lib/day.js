// The day's arithmetic: which talk a scan belongs to, when an open check-in
// closes, which talks count, and which halls need a nudge.
//
// PURE ON PURPOSE. The phone app imports this file through Vite, so it imports
// nothing (no node: modules, nothing that reaches the database) and never reads
// the clock: every function takes `now` or `at` from its caller. The server and
// the phone therefore count a day the same way.
//
// Shapes (times are epoch milliseconds; the database layer converts):
//   session  { key, hall_key, starts_at, ends_at, countable, kind }
//   hall     { key, name }
//   liveMap  { [sessionKey]: { started_at?, ended_at? } }  what hall managers pressed
//   scan     { session_key, action: 'in' | 'out', at }      for ONE person
//
// A scan is never refused here: sessionAt always answers with the closest talk
// and says how sure it is (ok, early, late, between).

export const IN_OPENS_BEFORE_MIN = 20
export const OUT_CLOSES_AFTER_MIN = 30
export const OVERRUN_MAX_MIN = 90
export const NUDGE_AFTER_MIN = 5
// A phone clock is trusted only this far into the future; past it the server stamps the scan itself.
export const CLOCK_SLACK_MS = 120_000

const MIN = 60_000

/**
 * The session's real start and end: the hall manager's times where set, else
 * the schedule's. A started, unended session may overrun, but never more than
 * OVERRUN_MAX_MIN past its slot, so a forgotten End cannot run forever.
 */
export function bounds(session, live) {
  const start = live?.started_at ?? session.starts_at
  let cap = session.ends_at + OVERRUN_MAX_MIN * MIN
  // Started after its own cap (a very late Start): give it its scheduled length from the real
  // start, so start is never after end.
  if (start > cap) cap = start + (session.ends_at - session.starts_at)
  const end = live?.ended_at ?? (live?.started_at ? cap : session.ends_at)
  return { start, end: Math.min(end, cap) }
}

// Started, and not ended yet (for overrunning/hallsToCheck: what is true now).
const isLive = (live) => Boolean(live?.started_at) && !live?.ended_at
// Has a Start stamp, ended or not. sessionAt uses this so a phone that syncs after End gets the
// same answer as a scan sent at the time, as long as the End came after the scan.
const wasStarted = (live) => Boolean(live?.started_at)

/**
 * The session in `hallKey` that a scan at `at` belongs to. Breaks never match.
 * Inside a session's window (bounds(), inclusive) it is `ok`. Outside every window, in a gap:
 * for an `in` scan the next talk if it starts within IN_OPENS_BEFORE_MIN (`early`), else the
 * previous one if it ended within OUT_CLOSES_AFTER_MIN (`late`); for an `out` scan (or no action)
 * the previous one comes first. Otherwise the nearer of the two (`between`). Null only when the
 * hall has no sessions.
 *
 * Windows overlap when a talk overruns into the next slot. The one that was started wins, else the
 * later-starting. But an `in` scan after a started talk's SCHEDULED end belongs to another talk
 * whose scheduled or early window holds it (a forgotten End must not swallow the next talk's
 * check-ins). Check-outs stay with the started talk. "Started" means it has a Start stamp, not
 * "has no End yet", so a later End stamp does not change the answer for a scan made before it
 * (an End pressed BEFORE the scan is new information and can change it).
 * A talk that started late keeps `in` scans until max(scheduled end, started_at + scheduled length).
 */
export function sessionAt(sessions, liveMap, hallKey, at, action) {
  const rows = sessions
    .filter((s) => s.hall_key === hallKey && s.kind !== 'break')
    .map((session) => ({ session, ...bounds(session, liveMap?.[session.key]), started: wasStarted(liveMap?.[session.key]) }))
  if (!rows.length) return { session: null, note: 'between' }

  const pick = (pool) => {
    const pref = pool.some((r) => r.started) ? pool.filter((r) => r.started) : pool
    return pref.reduce((a, b) => (b.start > a.start ? b : a))
  }
  const holding = rows.filter((r) => at >= r.start && at <= r.end)
  if (holding.length) {
    if (action === 'in') {
      const overrun = (r) => r.started && at > Math.max(r.session.ends_at, r.start + (r.session.ends_at - r.session.starts_at))
      if (holding.some(overrun)) {
        const others = rows.filter((r) => !overrun(r) && at >= Math.min(r.start, r.session.starts_at) - IN_OPENS_BEFORE_MIN * MIN && at <= r.end)
        const inside = others.filter((r) => at >= r.start)
        if (inside.length) return { session: pick(inside).session, note: 'ok' }
        if (others.length) return { session: others.reduce((a, b) => (b.start < a.start ? b : a)).session, note: 'early' }
      }
    }
    return { session: pick(holding).session, note: 'ok' }
  }

  const next = rows.filter((r) => r.start > at).reduce((a, b) => (!a || b.start < a.start ? b : a), null)
  const prev = rows.filter((r) => r.end < at).reduce((a, b) => (!a || b.end > a.end ? b : a), null)
  const early = next && next.start - at <= IN_OPENS_BEFORE_MIN * MIN
  const late = prev && at - prev.end <= OUT_CLOSES_AFTER_MIN * MIN
  if (action === 'in' && early) return { session: next.session, note: 'early' }
  if (late) return { session: prev.session, note: 'late' }
  if (early) return { session: next.session, note: 'early' }
  if (next && prev) return { session: (next.start - at < at - prev.end ? next : prev).session, note: 'between' }
  return { session: (next ?? prev).session, note: 'between' }
}

/**
 * One person's time in each session they checked in to. `out` is the first
 * `out` scan after their first `in`; failing that the time of their next `in`
 * at another session (`next-in`); failing that the session's real end (`end`).
 * A next check-in later than the session's end is capped at the end.
 */
export function attendance(scans, sessions, liveMap) {
  const out = {}
  const known = new Set(sessions.map((s) => s.key))
  for (const session of sessions) {
    const mine = scans.filter((x) => x.session_key === session.key)
    const ins = mine.filter((x) => x.action === 'in').map((x) => x.at)
    if (!ins.length) continue
    const firstIn = Math.min(...ins)
    const end = bounds(session, liveMap?.[session.key]).end

    const outs = mine.filter((x) => x.action === 'out' && x.at > firstIn).map((x) => x.at)
    if (outs.length) {
      out[session.key] = { in: firstIn, out: Math.min(...outs), closedBy: 'scan' }
      continue
    }
    const elsewhere = scans
      .filter((x) => x.action === 'in' && x.session_key !== session.key && known.has(x.session_key) && x.at > firstIn)
      .map((x) => x.at)
    const nextIn = elsewhere.length ? Math.min(...elsewhere) : null
    out[session.key] = nextIn !== null && nextIn <= end
      ? { in: firstIn, out: nextIn, closedBy: 'next-in' }
      : { in: firstIn, out: Math.max(end, firstIn), closedBy: 'end' }
  }
  return out
}

/** The countable sessions (not warm-ups) the person checked in to, in agenda order. */
export function talksAttended(attendanceMap, sessions) {
  return sessions.filter((s) => s.countable && attendanceMap[s.key]).map((s) => s.key)
}

/** Started, not ended, and past its slot by more than NUDGE_AFTER_MIN. */
export function overrunning(session, live, now) {
  return isLive(live) && now > session.ends_at + NUDGE_AFTER_MIN * MIN
}

const URGENCY = { overrunning: 3, 'not-ended': 2, 'not-started': 1 }

/**
 * The halls a person should check on, at most one row per hall (its most urgent
 * problem). `not-started`: more than NUDGE_AFTER_MIN past the scheduled start,
 * never started, and the slot not over yet (a talk that never ran must not nag all day once its
 * slot has passed; by then the hall has moved on). `not-ended`: the next session in the
 * hall has started but this one was never ended. `overrunning`: see overrunning().
 */
export function hallsToCheck(halls, sessions, liveMap, now) {
  const rows = []
  for (const hall of halls) {
    const inHall = sessions
      .filter((s) => s.hall_key === hall.key && s.kind !== 'break')
      .sort((a, b) => a.starts_at - b.starts_at)
    let worst = null
    inHall.forEach((session, i) => {
      const live = liveMap?.[session.key]
      let reason = null
      if (overrunning(session, live, now)) reason = 'overrunning'
      else if (isLive(live) && inHall.slice(i + 1).some((n) => liveMap?.[n.key]?.started_at)) reason = 'not-ended'
      else if (!live?.started_at && !live?.ended_at && now > session.starts_at + NUDGE_AFTER_MIN * MIN && now < session.ends_at) {
        reason = 'not-started'
      }
      if (reason && (!worst || URGENCY[reason] > URGENCY[worst.reason])) worst = { hall, session, reason }
    })
    if (worst) rows.push(worst)
  }
  return rows
}
