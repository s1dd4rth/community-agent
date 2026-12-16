// What the community actually produced: who registered, and what people asked
// for. One endpoint, admin only.
//
// SEPARATE FROM /api/ops ON PURPOSE. That one answers "what is happening on the
// floor right now" during an event — scans, stations, presence — and it is read
// by volunteers on their phones with a station credential in play. This answers
// "what has come in since we last looked", between events, and every field it
// returns is personal data. Two different questions, two different audiences,
// and merging them would mean the floor dashboard carrying four hundred email
// addresses it has no use for.
//
// EVERYTHING HERE IS PERSONAL DATA. Names, addresses, employers, and the things
// people asked us to run. It is behind the admin credential, it is Disallow'd
// in robots.txt, and none of it is rendered on any public page. PRIVACY.md asks
// for the narrowest thing that answers the question; the question here is who
// is coming and what they want, so that is what it returns and nothing else.
import { get, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { countsByEvent, recentRegistrations } from '../../registrations.js'
import { recentTopics, topicStats } from '../../topics.js'
import { insights } from '../../insights.js'
import { viewsByMonth, topPages } from '../../pageviews.js'
import { loadSiteConfig } from '../../config.js'
import { readSite, coverage } from '../../site.js'
import { checkinCounts } from '../../checkin.js'
import { enabledNow } from '../../events.js'

get('/api/dashboard', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'admin')) return json({ ok: false, error: 'unauthorized' }, 401)

  // Optional filter, so "who is coming to the October one" is one click rather
  // than reading four hundred rows.
  const eventSlug = url.searchParams.get('event') || null
  const limit = Number(url.searchParams.get('limit')) || 100
  // With check-in off in every event the checkins table was never created.
  const checkinOn = await enabledNow('checkin')

  // FROM WHEN IT IS FAIR TO ASK "was this person told?".
  //
  // A deployment that migrated an existing community carries rows that predate
  // its own mail path — an export from whatever ran the events before, which
  // never had a confirmation to send. Counting those as failures buries the
  // handful that are real, and a panel that reads 67 when the answer is 0
  // trains whoever sees it to ignore the panel.
  //
  // Configured, never guessed: only the operator knows when their sending
  // started. Left unset there is no cutoff at all, and insights() falls back to
  // excluding rows a bulk import marked — which is the more reliable half of
  // the answer anyway. See unconfirmed() for why a date alone is not enough.
  // Read once and reused below for the archive's own gaps: two readSite() calls
  // would parse the same file twice and could disagree if it changed between.
  const parsed = readSite(await loadSiteConfig().catch(() => null))
  const since = parsed.site.mailLiveFrom

  const [rawCounts, registrations, topics, stats, numbers, views, pages, archive, arrived] = await Promise.all([
    countsByEvent(),
    recentRegistrations({ eventSlug, limit, checkins: checkinOn }),
    recentTopics(limit),
    topicStats(),
    insights({ since }),
    // Our own copy of the one number Vercel drops after thirty days. Kept
    // separately from everything above because it is the only figure here that
    // is about strangers rather than about people who gave us their name.
    viewsByMonth().catch(() => []),
    topPages({ days: 3650 }).catch(() => []),
    // The archive's own gaps, computed from the config rather than the
    // database: how much of it has a write-up, and how much was recorded.
    Promise.resolve().then(() => coverage(parsed.events)).catch(() => null),
    // Checked in at the door, per event. Counted from the rows, like the
    // registrations beside it — and only where some event checks people in:
    // with check-in off everywhere there is no checkins table to count.
    checkinOn ? checkinCounts() : {},
  ])

  // Checked in, beside registered. Registered is the denominator, and it
  // travels with it, because "18 checked in" means nothing without "of 27".
  const counts = rawCounts.map((c) => ({ ...c, checkedIn: arrived[c.event_slug] || 0 }))

  return json({
    ok: true,
    // Counted from the rows rather than from a running total kept somewhere
    // else. A denominator that is stored is a denominator that goes stale.
    counts,
    registrations: registrations.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      event: r.event_slug,
      at: r.received_at,
      checkedInAt: r.checked_in_at || null,
    })),
    topics: topics.map((t) => ({
      id: t.id, topic: t.topic, name: t.name, email: t.email, at: t.received_at,
    })),
    topicStats: stats,
    // Counted here rather than reported by a visitor's browser. These answer
    // the questions an analytics script cannot: whether people come back, and
    // whether anybody was quietly never told they had registered.
    months: numbers.months,
    repeat: numbers.repeat,
    unconfirmed: numbers.unconfirmed,
    unconfirmedSince: numbers.unconfirmedSince,
    archive: archive && {
      past: archive.past,
      written: archive.written,
      recorded: archive.recorded,
      unwritten: archive.unwritten.length,
    },
    viewsByMonth: views,
    topPages: pages,
    filteredBy: eventSlug,
  })
})
