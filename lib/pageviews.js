// Counting page views ourselves, because the hosted number expires.
//
// Vercel's analytics answers far more than this — visitors, countries,
// referrers, devices — and keeps it for thirty days on the free plan. This
// keeps one number for ever: how many times each page was read, per day. The
// two are not competing. One is depth over a short window, this is a thin line
// that never gets cut.
//
// A ROLLUP, NOT A LOG. One row per path per day, incremented in place. The
// table grows with the number of pages, not with traffic.
//
// AND IT MUST NEVER COST A READER THE PAGE. Reading pages currently make no
// database call at all — the config is in memory — so this adds the first one,
// and that is a real cost honestly taken rather than hidden. Everything below
// is arranged so the worst case is a lost count, never a slow page and never a
// failed one: the write is bounded by a timeout, every error is swallowed after
// being logged once, and the caller is never given anything to await that can
// reject.
import { db } from './db.js'

// Long enough for a healthy round trip to Neon, short enough that a database
// having a bad minute cannot become a site having a bad minute.
const BUDGET_MS = 400

// Only real pages. Assets, the API and the operational screens are either not
// documents or not public, and counting them would put noise in the one series
// this table exists to keep clean.
//
// The PUBLIC READING PAGES, which is exactly the set lib/http/routes/documents.js
// serves: the front page, the archive, and one page per event. Not /scan, /ops
// or /feedback — those are the operational screens, they are behind a
// credential, and a volunteer refreshing a queue all afternoon is not a reader.
// Not /api/*, which is not a document. Deliberately a fixed rule rather than a
// configurable one: a counter whose denominator can be edited is a counter
// whose history means something different depending on when you look at it.
const COUNTABLE = /^\/(?:$|events(?:$|\/))/

/** Whether a path is one we keep a number for. Exported so a test can say why. */
export const countable = (path) => COUNTABLE.test(path)

/**
 * Today's date where the community actually is.
 *
 * A UTC bucket is wrong for everybody who is not on UTC, and wrong in a way
 * that is hard to argue with once seen. At +05:30 the day boundary lands at
 * half past five in the morning, so a page read at 1am on a Sunday is filed
 * under Saturday — and the number then disagrees with somebody who knows
 * perfectly well when they read it. Small, and exactly the kind of quiet
 * wrongness that makes a series stop being trusted.
 *
 * The offset is written out in the config rather than derived from the event's
 * timezone name, because turning "Asia/Kolkata" into a number is a
 * daylight-saving question and this one is not: it is which calendar day to
 * file a row under, and an hour of drift twice a year does not change that.
 *
 * Falls back to UTC when no offset is configured, because a bucket an hour out
 * is better than no counting at all.
 */
export function localDay(utcOffset, now = new Date()) {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(String(utcOffset || ''))
  if (!m) return now.toISOString().slice(0, 10)
  const minutes = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
  return new Date(now.getTime() + minutes * 60_000).toISOString().slice(0, 10)
}

let warned = false

/**
 * Record one view. Resolves to true if it was counted, false otherwise.
 *
 * NEVER REJECTS. A counter that can throw is a counter that takes the site
 * down on the day the database is slow, and no number is worth that.
 *
 * @param {string} path   already-normalised request path
 * @param {string} [today] ISO date, injectable so a test is not at the mercy of
 *   the clock or of which side of midnight UTC it runs on.
 */
export async function countView(path, today = new Date().toISOString().slice(0, 10)) {
  if (!countable(path)) return false
  try {
    const sql = db()
    const write = sql`
      insert into page_views (day, path, views) values (${today}, ${path}, 1)
      on conflict (day, path) do update set views = page_views.views + 1`
    // Bounded. A hung connection resolves as a lost count rather than a hung
    // response; Promise.race leaves the query running, which is fine — it
    // either lands or it does not, and either way nobody waited for it.
    const timeout = new Promise((resolve) => setTimeout(() => resolve('slow'), BUDGET_MS))
    return (await Promise.race([write.then(() => 'ok'), timeout])) === 'ok'
  } catch (err) {
    // Once. A database that is down would otherwise write a line per request,
    // which turns one problem into two.
    if (!warned) {
      warned = true
      console.error('pageviews: not counting —', err?.message || err)
    }
    return false
  }
}

/** Reset the one-shot warning, so a test can assert it happens at all. */
export const _resetWarningForTests = () => { warned = false }

/**
 * Views per day across the whole site, oldest first.
 *
 * The shape of attention over time, which is the question a thirty-day window
 * cannot answer: whether last month was unusual, and whether the archive is
 * read more this year than last.
 */
export async function viewsByDay({ days = 90 } = {}) {
  const sql = db()
  return sql`
    select to_char(day, 'YYYY-MM-DD') as day, sum(views)::int as views
    from page_views
    where day >= current_date - ${Math.min(Number(days) || 90, 3650)}::int
    group by 1 order by 1`
}

/** The most-read pages over a window. */
export async function topPages({ days = 90, limit = 15 } = {}) {
  const sql = db()
  return sql`
    select path, sum(views)::int as views
    from page_views
    where day >= current_date - ${Math.min(Number(days) || 90, 3650)}::int
    group by 1 order by 2 desc limit ${Math.min(Number(limit) || 15, 100)}`
}

/** Views per month, for the long record. */
export async function viewsByMonth() {
  const sql = db()
  return sql`
    select to_char(date_trunc('month', day), 'YYYY-MM') as month, sum(views)::int as views
    from page_views group by 1 order by 1`
}
