// The public reading pages: the front page, the archive, and every event.
//
// Registered as a FALLBACK rather than routes, because the router matches paths
// exactly and has stayed small by refusing to learn patterns — and
// /events/<slug> is a pattern. The same reasoning spa.js uses, one layer
// earlier in the chain: this claims the paths it owns and returns null for
// everything else, so the app shell still answers /scan, /ops and the rest.
//
// ORDER MATTERS AND IS SET IN app.js. This must be imported BEFORE spa.js, or
// the shell claims '/' first and a reader gets an empty div where the front
// page should be.
import { fallback, html, isHead } from '../router.js'
import { countView, localDay } from '../../pageviews.js'
import { shape, suggest, deliverable } from '../../email.js'
import { record, existing } from '../../registrations.js'
import { suggestTopic, MAX_TOPIC } from '../../topics.js'
import { confirmRegistration } from '../../confirm.js'
import { loadSiteConfig } from '../../config.js'
import { enabledAnywhere } from '../../events.js'
import { readSite } from '../../site.js'
import { eventPage, archivePage, homePage, passPage, sitemap, robots } from '../render.js'
import { passValid, passFor, passUrl } from '../../checkin.js'
import QRCode from 'qrcode'

// Read once, at boot, for the reason spa.js gives: a file read per request is a
// read too many. The archive changes when somebody edits a config and restarts,
// which is the same cadence as every other thing in this file.
//
// Read through loadSiteConfig, which does NOT validate the event half. The
// archive is prose and must not depend on a judging rubric being present: a
// community that wants a website should be able to have one without inventing
// four tracks and a mail provider. readSite() is lenient for the same reason
// content.js is — a malformed 2023 webinar must never stop the server booting
// on the morning of the event happening today.
let cached = null
let teamsAnywhere = null
async function site() {
  if (cached) return cached
  const raw = await loadSiteConfig()
  cached = readSite(raw)
  // Whether any event runs the hackathon app (teams, and everything built on
  // them). Read with the archive, at the same cadence and for the same reason.
  teamsAnywhere = enabledAnywhere(raw || {}, 'teams')
  if (cached.problems.length) {
    // Surfaced rather than swallowed. An event dropped for a typo otherwise
    // just fails to exist, and whoever wrote it has nowhere to look.
    console.warn(`documents: ${cached.problems.length} problem(s) in site config:`)
    for (const p of cached.problems) console.warn(`  ${p}`)
  }
  return cached
}

export const _resetForTests = () => { cached = null; teamsAnywhere = null }

// The app's screens that exist only to run a hackathon: they answer once some
// event switches teams on. (Each will be gated on its own feature once the
// router knows features; until then teams stands for the hackathon app.)
const EVENT_SCREENS = new Set([
  '/register', '/team', '/feedback', '/feedback/summary',
  '/judge', '/print', '/scan', '/ops',
])

const xml = (body) => new Response(body, {
  status: 200, headers: { 'content-type': 'application/xml; charset=utf-8' },
})

// A very small in-process limit on how often one address may post.
//
// NOT security, and it must not be mistaken for it: a process restart clears
// it, and a serverless deployment has many processes that never compare notes.
// It exists to stop one script hammering one instance, which is the failure
// this form will actually meet. Real abuse protection is the honeypot plus a
// human reading the list before anyone is mailed.
const seen = new Map()
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 5

function tooMany(request, now) {
  // Behind a proxy the socket address is the proxy. x-forwarded-for is
  // trivially spoofed, so this is a courtesy limit on honest clients rather
  // than a control — which is exactly what the comment above says it is.
  const who = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  const hits = (seen.get(who) || []).filter((t) => now - t < WINDOW_MS)
  hits.push(now)
  seen.set(who, hits)
  // Bounded so a long-running process cannot grow this map without limit.
  if (seen.size > 5000) for (const [k, v] of seen) if (!v.some((t) => now - t < WINDOW_MS)) seen.delete(k)
  return hits.length > MAX_PER_WINDOW
}

export const _resetLimitsForTests = () => seen.clear()

/**
 * Somebody registering from the page.
 *
 * POST-then-REDIRECT, never POST-then-render. A rendered POST response leaves
 * the submission in the browser's history, so a refresh or a back button
 * re-submits it — and the person doing that is usually somebody who was not
 * sure it worked the first time. The outcome comes back as a query parameter
 * on a GET, which is safe to reload and safe to share.
 */
async function handleRegistration(request, url, path, events, site) {
  const slug = path.slice('/events/'.length).toLowerCase()
  const event = events.find((e) => e.slug === slug)
  if (!event) return null

  const back = (params) => new Response(null, {
    status: 303,
    headers: { location: `/events/${slug}?${new URLSearchParams(params)}#register` },
  })

  const form = await request.formData().catch(() => null)
  if (!form) return back({ r: 'server_error' })

  const name = String(form.get('name') || '').trim()
  const email = String(form.get('email') || '').trim()

  // The honeypot. A human never sees this field and never fills it, so anything
  // in it came from something filling every input it found. Answered with the
  // ordinary success page rather than an error: telling a bot which check it
  // failed is how the next version of it stops failing that check.
  if (String(form.get('website') || '').trim()) return back({ r: 'ok' })

  if (!name || !email) return back({ r: 'error', e: 'name_and_email_required', name, email })
  // THE ADDRESS IS THE WHOLE POINT OF THE FORM. Everything else can be wrong
  // and corrected later; a wrong address means the person never hears anything
  // and nobody finds out until they do not turn up.
  //
  // Still deliberately loose, for exactly the reason the regex this replaces
  // gave: addresses are stranger than any pattern a form should enforce, and
  // rejecting a valid one is a worse failure than accepting a typo. shape() is
  // that same judgement with the per-label checks a one-line regex cannot
  // express — it is what catches "b-.com", not what rejects "o'brien".
  if (!shape(email)) return back({ r: 'error', e: 'bad_email', name, email })

  // A near miss on a domain we know. OFFERED AS A QUESTION, NEVER APPLIED: we
  // are guessing, and a form that rewrites what somebody typed is worse than
  // one that asks. Answered by resubmitting, which is why what they typed goes
  // back with it.
  // Against this community's providers when the config names them, and the
  // built-in list otherwise. An empty array from readSite() means unset, not
  // "suggest nothing" — passing it through as a real override would silently
  // switch the check off for everybody who never wrote the field.
  const meant = suggest(email, site.emailDomains?.length ? { domains: site.emailDomains } : {})
  if (meant && form.get('confirmed') !== email) {
    return back({ r: 'error', e: 'email_typo', suggest: meant, name, email })
  }

  // BEFORE the DNS lookup, not after. This sat below it, so the one expensive
  // step in the handler — a resolution of whatever domain the caller chose, up
  // to the timeout — ran for every request including the ones already over the
  // limit. A limiter that only takes effect after the costly work is a limiter
  // in name. It is still the courtesy limit the comment above says it is; the
  // point is that it now guards the thing worth guarding.
  if (tooMany(request, Date.now())) return back({ r: 'error', e: 'too_many', name, email })

  // The only check here that asks the world rather than guessing. FAILS OPEN on
  // any resolver trouble, so a DNS hiccup never costs somebody their seat.
  const reach = await deliverable(email)
  if (!reach.ok) return back({ r: 'error', e: 'email_unreachable', name, email })

  try {
    const already = await existing({ email, eventSlug: slug })
    if (already) return back({ r: 'already' })
    const row = await record({ email, name, eventSlug: slug, payload: { source: 'site', event: event.title } })

    // THE REGISTRATION IS THE COMMITMENT; the email is a courtesy on top of it.
    // So this is awaited but never allowed to fail the request: somebody whose
    // row is safely written must not be told to try again because a mail
    // provider was having a bad minute, and then register a second time.
    //
    // What it must never do is claim more than happened. The page says "you
    // are registered" and stops — it does not say "check your inbox", because
    // this send may legitimately not have occurred.
    const mail = await confirmRegistration({ name, email, event, site, registrationId: row?.id }).catch((err) => {
      console.error(`register ${slug}: confirmation not sent:`, err.message)
      return { sent: false, reason: err.message }
    })
    if (!mail.sent) console.warn(`register ${slug}: recorded ${email}, no confirmation (${mail.reason})`)
    return back({ r: 'ok' })
  } catch (e) {
    // Never a stack, and never a silent success. Somebody who is told they are
    // registered when the insert failed will turn up to a door with no record.
    console.error(`register ${slug}:`, e)
    return back({ r: 'error', e: 'server_error', name, email })
  }
}

/**
 * Somebody saying what the next session should be about.
 *
 * POST-then-REDIRECT, like registration and for the same reason: a rendered
 * POST leaves the submission in history, and a refresh re-sends it.
 */
async function handleSuggestion(request) {
  const back = (params) => new Response(null, {
    status: 303,
    headers: { location: `/?${new URLSearchParams(params)}#suggest` },
  })

  const form = await request.formData().catch(() => null)
  if (!form) return back({ t: 'error' })

  // The same trap as registration, answered the same way: with the ordinary
  // success page. Telling a bot which check it failed is how the next version
  // of it stops failing that check.
  if (String(form.get('website') || '').trim()) return back({ t: 'ok' })

  const topic = String(form.get('topic') || '').trim().slice(0, MAX_TOPIC)
  const name = String(form.get('name') || '').trim().slice(0, 120)
  const email = String(form.get('email') || '').trim().slice(0, 200)

  if (!topic) return back({ t: 'error' })
  // The sentence travels back with the refusal, so a rate limit does not also
  // cost somebody the thought they just spent a minute writing. Theirs, going
  // to their own browser, and escaped where it lands on the page.
  if (tooMany(request, Date.now())) return back({ t: 'too_many', topic })

  // An address is optional, so a malformed one is not worth refusing the whole
  // suggestion over — the topic is the thing being collected. It is dropped
  // rather than stored, because an address we know to be wrong is worse than
  // none: it looks like a way to reply and is not.
  const usable = email && shape(email) && !suggest(email) ? email : null

  try {
    // An id the database returned, or it did not happen.
    const row = await suggestTopic({ topic, name: name || null, email: usable })
    return row?.id ? back({ t: 'ok' }) : back({ t: 'error' })
  } catch (e) {
    console.error('suggestion:', e)
    return back({ t: 'error' })
  }
}

fallback(async (request, url, path) => {
  if (request.method === 'POST' && path.startsWith('/events/')) {
    const { site: s, events } = await site()
    if (!events.length) return null
    return handleRegistration(request, url, path, events, s)
  }
  if (request.method === 'POST' && path === '/') {
    // Only where there is a site at all. On a plain hackathon deployment the
    // front page belongs to the app, and claiming its POST would break it.
    const { site: s } = await site()
    if (!s.name) return null
    return handleSuggestion(request)
  }
  if (request.method !== 'GET') return null

  const { site: s, events } = await site()
  // Nothing configured at all: no archive to serve. Returning null hands
  // every path back to the app.
  if (!events.length && !s.name) return null

  // ── the hackathon's screens, on a site that is not running one ──────────
  //
  // The app carries the whole event day — sign-up, team pages, judging,
  // badges, the scanner — and served every one of them on a community site
  // with no hackathon configured. /register was the one that mattered: a
  // working form, posting to a working endpoint, recording people under no
  // event, so nobody would ever count them or tell them anything.
  //
  // Off rather than removed. They answer the moment an event switches teams on.
  if (EVENT_SCREENS.has(path) && !teamsAnywhere) {
    // Somebody typing /register wants to sign up for something, and the
    // archive is where every upcoming event and its own form is. 302, not 301:
    // this answer is true only while no hackathon is configured.
    if (path === '/register') return new Response(null, { status: 302, headers: { location: '/events' } })
    // The scanner's address, answered by the door screen a community site
    // does use. Only here: with a hackathon configured, /scan is the badge
    // scanner and stays that.
    if (path === '/scan') return new Response(null, { status: 302, headers: { location: '/checkin' } })
    // A real 404 with the site around it, the same answer an unknown event gets.
    return html(archivePage(events, s), 404)
  }

  // NOT ON A HEAD. An uptime monitor, a link checker, or a crawler deciding
  // whether a URL is worth fetching all ask this way, and none of them read
  // anything. A monitor polling the front page once a minute is fourteen
  // hundred imaginary reads a day, and a number wrong in the flattering
  // direction is the kind nobody goes looking for. isHead() is how the router
  // says so; before this there was nothing in the platform that had to ask.
  //
  // Awaited, but countView never rejects and is bounded by its own timeout, so
  // the worst this can cost a reader is a few hundred milliseconds once — never
  // an error, never a page that does not arrive.
  if (!isHead(request)) await countView(path, localDay(s.utcOffset))

  // The outcome of a suggestion, arriving back as a plain GET. Read only into
  // a fixed set of states — a value from a query string is a value a stranger
  // chose, and it reaches the page as a lookup key, never as text.
  if (path === '/') {
    const t = url.searchParams.get('t')
    const state = ['ok', 'error', 'too_many'].includes(t)
      // Only the refusals give the sentence back. After a success the box is
      // empty on purpose: re-filling it invites the same thought to be sent
      // twice, and the person has already been told it landed.
      ? { topic: t, typedTopic: t === 'ok' ? '' : (url.searchParams.get('topic') || '').slice(0, MAX_TOPIC) }
      : {}
    return html(homePage(events, s, state))
  }
  if (path === '/events') return html(archivePage(events, s))

  // A door pass. Only a valid signature gets a page; anything else is the
  // archive with a 404, the same as an event that does not exist, so a guessed
  // id learns nothing — not even that the registration is there.
  if (path === '/pass') {
    const r = url.searchParams.get('r')
    const reg = passValid(r, url.searchParams.get('s')) ? await passFor(r) : null
    const e = reg && events.find((x) => x.slug === reg.event_slug)
    if (!e) return html(archivePage(events, s), 404)
    const qr = await QRCode.toString(passUrl(s.url || url.origin, reg.id), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
    return html(passPage(e, s, { name: reg.name, qr, checkedInAt: reg.checked_in_at }))
  }
  if (path === '/robots.txt') {
    return new Response(robots(s), { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }
  if (path === '/sitemap.xml') {
    const body = sitemap(events, s)
    return body ? xml(body) : null
  }

  if (path.startsWith('/events/')) {
    const slug = path.slice('/events/'.length).toLowerCase()
    const found = events.find((e) => e.slug === slug)
    // A 404 for an unknown event, NOT a fall-through to the app shell. The
    // shell would answer 200 with a client-side not-found page, which tells a
    // crawler the page exists and is fine — and that is how a dead URL stays
    // in an index for months.
    if (!found) return html(archivePage(events, s), 404)
    // The outcome of a POST, arriving back as a plain GET. Only ever read into
    // a fixed set of states — a value from a query string is a value a stranger
    // chose, and it reaches the page as a lookup key, never as text.
    const r = url.searchParams.get('r')
    const state = r === 'ok' || r === 'already'
      ? { status: r }
      : (r === 'error'
        ? {
          status: 'error',
          error: url.searchParams.get('e') || 'server_error',
          name: url.searchParams.get('name') || '',
          email: url.searchParams.get('email') || '',
        }
        : {})
    return html(eventPage(found, s, state))
  }

  return null
})
