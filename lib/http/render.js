// The pages a stranger reads, rendered as documents on the server.
//
// WHY THESE ARE NOT THE APP. Every screen in this platform is a React route
// served from one shell, and for the operational half that is exactly right: a
// volunteer opens /scan once and works out of it for two days. The archive is
// the opposite kind of thing. Somebody arrives from a search result, reads one
// page, and decides whether this community is worth a Saturday. That visitor
// is a READER, and half the time that visitor is a crawler.
//
// The shell cannot serve them. It answers every path with the same empty
// <div id="root"> and the same <title>, so an eighteen-event archive looks like
// eighteen copies of one blank page to anything that does not run JavaScript —
// which is the entire premise of an archive that is supposed to be findable.
// So the reading pages are rendered here, as HTML, with no JavaScript at all,
// and the app keeps the screens that are actually applications.
//
// PROSE IS NOT MARKUP — AND THIS IS WHERE THAT GUARANTEE USUALLY DIES.
// content.js says it, Content.jsx keeps it, and both get it for free because
// React escapes by default. Assembling HTML by hand throws that away silently:
// the first `${text}` in a template literal is an injection, and the page still
// looks correct in every test that checks for the words being present. So
// EVERYTHING interpolated here goes through esc(), the only exception is markup
// this file wrote itself, and there is a test that pastes a script tag into
// every field to prove it.

import { indexOf, nextUp } from '../site.js'

/**
 * HTML-escape. Applied to every value that came from a config, a database or a
 * person, without exception.
 *
 * Quotes are escaped as well as brackets, because these values also land in
 * attributes — `content="..."` in a meta tag is the most common place an
 * unescaped quote turns text into markup.
 */
export const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * JSON for a <script type="application/ld+json"> block.
 *
 * Escaping `<` is the whole job: a string containing "</script>" anywhere in
 * the structured data would close the block early and everything after it would
 * be parsed as markup. JSON.stringify does not do this, and the result renders
 * fine right up until an event title contains a bracket.
 */
const ld = (o) => JSON.stringify(o).replace(/</g, '\\u003c')

// A date a person reads. Fixed locale and UTC on purpose: the server's timezone
// must not decide what an archive page says, or the same event renders as the
// 30th in one region and the 29th in another.
const readable = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
})

const span = (e) => (e.end && e.end !== e.start
  ? `${readable(e.start)} – ${readable(e.end)}`
  : readable(e.start))

// Deliberately small, deliberately inline. An external stylesheet is a second
// request before a reader sees anything, and this is under 2KB — the whole page
// arrives in one round trip. Both themes are defined because a document that
// ignores the reader's preference is a document that glares at them at night.
const CSS = `
:root{--bg:#fbfbf9;--card:#fff;--line:#e3e3dd;--text:#17191c;--dim:#5b6069;--accent:#26415e}
@media (prefers-color-scheme:dark){:root{--bg:#14161a;--card:#191c21;--line:#2a2e35;--text:#eceef1;--dim:#9aa1ab;--accent:#9fc0e0}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.wrap{max-width:44rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
a{color:var(--accent)}
header.site{border-bottom:1px solid var(--line);margin-bottom:2rem;padding-bottom:1.25rem}
header.site a{text-decoration:none;font-weight:700;color:var(--text)}
header.site p{margin:.35rem 0 0;color:var(--dim);font-size:.95rem}
h1{font-size:1.85rem;line-height:1.25;margin:0 0 .5rem}
h2{font-size:1.2rem;margin:2rem 0 .5rem}
.meta{color:var(--dim);font-size:.92rem;margin:0 0 1.75rem}
.tag{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:.1rem .55rem;font-size:.8rem;color:var(--dim);text-transform:lowercase}
ol.archive{list-style:none;padding:0;margin:0}
ol.archive li{border-top:1px solid var(--line);padding:1.1rem 0}
ol.archive a{text-decoration:none;font-weight:600;font-size:1.05rem}
ol.archive p{margin:.3rem 0 0;color:var(--dim);font-size:.9rem}
.embed{position:relative;padding-bottom:56.25%;height:0;margin:1.5rem 0;background:var(--card);border-radius:8px;overflow:hidden}
.embed iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.pending{border:1px dashed var(--line);border-radius:8px;padding:1rem 1.15rem;color:var(--dim);font-size:.94rem;margin:1.5rem 0}
footer{border-top:1px solid var(--line);margin-top:3rem;padding-top:1.25rem;color:var(--dim);font-size:.88rem}
.cta{margin:1.5rem 0}
.cta a{display:inline-block;background:var(--accent);color:var(--bg);text-decoration:none;font-weight:600;padding:.7rem 1.3rem;border-radius:8px}
ol.agenda{list-style:none;padding:0;margin:.5rem 0 0}
ol.agenda li{display:flex;gap:1rem;align-items:baseline;border-top:1px solid var(--line);padding:.7rem 0;flex-wrap:wrap}
ol.agenda .at{min-width:7.5rem;color:var(--dim);font-size:.88rem;font-variant-numeric:tabular-nums}
ol.agenda span:last-child{flex:1 1 14rem}
form.register{margin:.5rem 0 0;max-width:26rem}
form.register label{display:block;font-size:.9rem;font-weight:600;margin:.9rem 0 .3rem}
form.register input{width:100%;padding:.6rem .7rem;border:1px solid var(--line);border-radius:7px;background:var(--card);color:var(--text);font:inherit}
form.register button{margin-top:1.1rem;background:var(--accent);color:var(--bg);border:0;font:inherit;font-weight:600;padding:.7rem 1.3rem;border-radius:8px;cursor:pointer}
.hint{color:var(--dim);font-size:.85rem;margin:.45rem 0 0}
form.register textarea{width:100%;padding:.6rem .7rem;border:1px solid var(--line);border-radius:7px;background:var(--card);color:var(--text);font:inherit;resize:vertical}
.lede{color:var(--dim);margin:.25rem 0 1rem}
.opt{color:var(--dim);font-weight:400;font-size:.85rem}
.said{border:1px solid var(--accent);border-radius:8px;padding:.7rem 1rem;margin:1rem 0}
.error{color:#a8342b;font-weight:600;margin:.5rem 0}
@media (prefers-color-scheme:dark){.error{color:#f08b80}}
.ok{border:1px solid var(--accent);border-radius:10px;padding:1rem 1.25rem;margin:1.25rem 0}
.ok p{margin:0}
.ok p+p{margin-top:.4rem;color:var(--dim)}
/* Off-screen, NOT display:none — several bots skip anything display-none, so
   hiding it that way is how you advertise the trap. */
.trap{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.detail{display:block;color:var(--dim);font-size:.9rem;margin-top:.15rem}
.next{border:1px solid var(--accent);border-radius:10px;padding:1.15rem 1.3rem;margin:1.5rem 0}
.next a{text-decoration:none;font-weight:700;font-size:1.1rem}
/* The door pass. The QR sits on a white field in both themes, because a
   camera reads dark modules on a light ground and nothing else. */
section.pass{max-width:26rem}
.pass-qr{background:#fff;padding:1rem;border-radius:8px;margin:1.25rem 0 .75rem;max-width:20rem}
.pass-qr svg{display:block;width:100%;height:auto}
.pass-name{font-size:1.4rem;font-weight:600;margin:0 0 .75rem}
`.trim()

/**
 * The document. Everything a reading page shares.
 *
 * `head` and `body` are markup this file assembled and are NOT escaped —
 * they are the one exception named at the top. Every value inside them was
 * escaped where it was interpolated.
 */
function doc({ title, description, canonical, image = null, head = '', body, noindex = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
${noindex ? '<meta name="robots" content="noindex">' : ''}
${description ? `<meta name="description" content="${esc(description)}">` : ''}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
<meta property="og:title" content="${esc(title)}">
${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
${canonical ? `<meta property="og:url" content="${esc(canonical)}">` : ''}
<meta property="og:type" content="website">
${image ? `<meta property="og:image" content="${esc(image)}">` : ''}
${image ? `<meta name="twitter:image" content="${esc(image)}">` : ''}
<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">
<style>${CSS}</style>
${head}
</head>
<body>
<div class="wrap">
${body}
</div>
</body>
</html>`
}

const header = (site) => `<header class="site">
<a href="/">${esc(site.name || 'Home')}</a>
${site.tagline ? `<p>${esc(site.tagline)}</p>` : ''}
</header>`

const footer = (site) => `<footer>
<p><a href="/events">All events</a>${site.subscribeUrl ? ` · <a href="${esc(site.subscribeUrl)}">Subscribe</a>` : ''}</p>
</footer>`

const paragraphs = (list) => list.map((p) => `<p>${esc(p)}</p>`).join('\n')

/**
 * One line about an event, for a listing and for the meta description.
 *
 * NOT simply the first paragraph. The first line of a migrated page is almost
 * always a display subtitle — "The Product Garden 🪴" — which as a search
 * result description tells a reader nothing they did not get from the title.
 * So this prefers the first paragraph that reads like a SENTENCE: long enough
 * to say something, and punctuated like prose rather than a heading.
 *
 * What happened beats what was promised, which is why `after` is searched
 * first. Trimmed to fit a result snippet, on a word boundary — a description
 * cut mid-word looks broken in the one place a stranger is deciding.
 */
export function summarise(e) {
  if (e.summary) return e.summary
  const sentence = (list) => list.find((p) => p.length >= 60 && /[.!?]["')\]]?$/.test(p))
  const best = sentence(e.after) || sentence(e.before)
    || e.after[0] || e.before[0] || `${e.title} — ${span(e)}.`
  if (best.length <= 160) return best
  const cut = best.slice(0, 160)
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:—-]$/, '')}…`
}

/**
 * schema.org/Event.
 *
 * This is the half of "local search presence" that is mechanical rather than
 * editorial: it states, in a form a search engine reads directly, that a real
 * event happened on a date in a place with named people at it. Thirty of them
 * is a claim about a community that prose alone cannot make legible.
 *
 * eventAttendanceMode is stated only when the config SAYS which it was, never
 * inferred from the presence of a venue — a hybrid event has a room and a
 * stream, and guessing 'offline' would tell a remote attendee there is no way
 * in. eventStatus is set for events that have not happened yet, where a search
 * engine will show it as an event a person can still attend; a past gathering
 * has no meaningful status and asserting one is worse than silence.
 */
const MODE = {
  online: 'https://schema.org/OnlineEventAttendanceMode',
  offline: 'https://schema.org/OfflineEventAttendanceMode',
  mixed: 'https://schema.org/MixedEventAttendanceMode',
}

/**
 * A site-relative path made absolute, or null.
 *
 * Structured data and og:image are both read AWAY from the page they came
 * from — by a crawler, by a chat client building a preview — so a relative
 * path there resolves against nothing and the image silently does not appear.
 * Returns null rather than a relative string when there is no site.url, so a
 * caller omits the field instead of publishing one that cannot be fetched.
 */
export function absolute(path, site) {
  if (!path) return null
  if (/^https?:\/\//i.test(path)) return path
  if (!site?.url) return null
  return `${site.url}${path.startsWith('/') ? '' : '/'}${path}`
}

/**
 * One person, as schema.org sees them.
 *
 * `url` is their own site and `sameAs` is every other page that is also them.
 * Together they are what lets a search engine treat a name on this site and a
 * profile somewhere else as one entity rather than two coincidences.
 */
const person = (o) => ({
  '@type': 'Person',
  name: o.name,
  ...(o.url ? { url: o.url } : {}),
  ...(o.sameAs?.length ? { sameAs: o.sameAs } : {}),
})

/**
 * The people behind an organisation, wrapped in the Role that names what they do.
 *
 * schema.org's Role pattern puts the Role between the subject and the object
 * and repeats the property name inside it. A bare member: { Person } is valid
 * and cannot say Convenor, and what somebody does here is the specific part
 * worth asserting.
 */
const members = (organisers = []) => organisers.map((o) => (o.role
  ? { '@type': 'OrganizationRole', roleName: o.role, member: person(o) }
  : person(o)))

function eventLd(e, site) {
  const url = site.url ? `${site.url}/events/${e.slug}` : undefined
  const image = absolute(e.poster, site)
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: e.title,
    startDate: e.time ? `${e.start}T${e.time}` : e.start,
    ...(e.end ? { endDate: e.end } : {}),
    ...(e.attendance ? { eventAttendanceMode: MODE[e.attendance] } : {}),
    ...(e.upcoming ? { eventStatus: 'https://schema.org/EventScheduled' } : {}),
    ...(url ? { url } : {}),
    description: summarise(e),
    ...(e.venue || e.city ? {
      location: {
        '@type': 'Place',
        name: e.venue || e.city,
        ...(e.city ? { address: { '@type': 'PostalAddress', addressLocality: e.city } } : {}),
      },
    } : {}),
    ...(e.speakers.length ? {
      performer: e.speakers.map((s) => ({
        '@type': 'Person', name: s.name, ...(s.url ? { sameAs: s.url } : {}),
      })),
    } : {}),
    // The organiser, and WHO the organiser is.
    //
    // This said only the community's name, which tells a crawler what a thing
    // is called and nothing about the people behind it. Naming them on every
    // event page — not only on the homepage — is what lets the identity be
    // resolved from whichever page somebody actually lands on, which for an
    // archive of events is almost never the front door.
    //
    // NOT A LINK. A visible cross-domain link templated onto every event page
    // is a link scheme; an identity assertion in structured data is the true
    // half of that idea, and it is invisible to a reader because it is not
    // addressed to one.
    organizer: {
      '@type': 'Organization',
      name: site.name,
      ...(site.url ? { url: site.url } : {}),
      ...(site.organisers?.length ? { member: members(site.organisers) } : {}),
    },
    ...(image ? { image } : {}),
    // Price, ONLY when somebody has said what it is, and only with a unit.
    //
    // `!= null` rather than a truthiness test, because free is 0 and 0 is
    // falsy — the obvious version of this line silently drops exactly the case
    // the field was added for. And "no price recorded" is not "free": saying
    // the second when we only know the first tells a search engine something
    // nobody told us, and it will repeat it.
    //
    // No validFrom. It means the moment tickets go on sale, and the only date
    // to hand is the event's own — which would claim registration opens on the
    // day it happens, when it has usually been open for weeks. A confidently
    // wrong date in structured data is worse than an absent one, because
    // nothing on the page contradicts it.
    ...(e.price != null && site.currency ? {
      offers: {
        '@type': 'Offer',
        price: String(e.price),
        priceCurrency: site.currency,
        availability: 'https://schema.org/InStock',
        ...(url ? { url } : {}),
      },
    } : {}),
  }
}

/**
 * The registration form.
 *
 * A PLAIN HTML FORM, posting to a URL, with no JavaScript anywhere in it. Not
 * nostalgia: this is the one control on the site where failure costs a person
 * their seat, and a fetch() handler is one bundle error away from a button
 * that looks fine and does nothing. A form element cannot fail that way — the
 * browser has done this since before any of us, and it works on a bad venue
 * connection, in a locked-down corporate browser, and with the tab restored
 * from memory an hour later.
 *
 * The honeypot is a real field, positioned off-screen rather than hidden with
 * `display:none` — several bots skip anything display-none, so hiding it that
 * way advertises the trap. A human never sees it and never fills it. A bot
 * fills every field it finds, and that is the whole detection.
 *
 * `state` renders the outcome back into the page after a redirect, because
 * this form has nowhere else to say anything.
 */
function registerForm(e, state = {}) {
  if (state.status === 'ok' || state.status === 'already') {
    return `<div class="ok">
<p><strong>${state.status === 'already' ? 'You are already registered.' : 'You are registered.'}</strong></p>
<p>${state.status === 'already'
  ? 'We already had your address for this one — nothing more to do.'
  : `We have your address for ${esc(e.title)}.`}</p>
</div>`
  }
  const MESSAGES = {
    name_and_email_required: 'Please give both a name and an email address.',
    bad_email: 'That email address does not look right — please check it.',
    too_many: 'Too many attempts from here just now. Please try again in a minute.',
    unknown_event: 'This event could not be found. Please follow the link again.',
    server_error: 'Something broke at our end. Please try again.',
  }
  // An unrecognised code still gets a message. It arrives from a query string,
  // so it can be anything at all — but somebody redirected here WAS told
  // something went wrong, and a form that then explains nothing reads as
  // broken. The generic line is the honest floor, and the code is used only as
  // a lookup key so nothing a stranger typed ever reaches the page as text.
  const err = state.status === 'error'
    ? (MESSAGES[state.error] || MESSAGES.server_error)
    : null

  return `<h2 id="register">Register</h2>
${err ? `<p class="error" role="alert">${esc(err)}</p>` : ''}
<form class="register" method="post" action="/events/${esc(e.slug)}#register">
<label for="reg-name">Your name</label>
<input id="reg-name" name="name" type="text" autocomplete="name" required
  value="${esc(state.name || '')}" maxlength="120">
<label for="reg-email">Email</label>
<input id="reg-email" name="email" type="email" autocomplete="email" required
  value="${esc(state.email || '')}" maxlength="200">
<p class="hint">We will only use this to tell you about this event.</p>
<div class="trap" aria-hidden="true">
<label for="reg-website">Leave this empty</label>
<input id="reg-website" name="website" type="text" tabindex="-1" autocomplete="off">
</div>
<button type="submit">Register</button>
</form>`
}

/** One event. */
export function eventPage(e, site, state = {}) {
  const canonical = site.url ? `${site.url}/events/${e.slug}` : null
  const speakers = e.speakers.filter((s) => s.name && s.name !== 'TODO')

  const body = [
    header(site),
    '<article>',
    `<h1>${esc(e.title)}</h1>`,
    `<p class="meta"><time datetime="${esc(e.start)}">${esc(span(e))}</time>`
      + (e.time ? ` · ${esc(e.time)}` : '')
      + ` · <span class="tag">${esc(e.format)}</span>`
      + (e.attendance ? ` · <span class="tag">${esc(e.attendance === 'offline' ? 'in person' : e.attendance)}</span>` : '')
      + (e.venue ? ` · ${esc(e.venue)}` : '')
      // Said on the page, not only in the structured data a person never sees.
      // `!= null` because free is 0: the truthiness version of this line hides
      // exactly the events most worth saying it about.
      + (e.price != null && site.currency
        ? ` · <span class="tag">${e.price === 0 ? 'Free' : `${esc(site.currency)} ${esc(e.price)}`}</span>`
        : '')
      + (speakers.length
        ? ` · with ${speakers.map((s) => (s.url
          // The speaker links their own profile, which is the credit that makes
          // being named on the page worth something to them.
          ? `<a href="${esc(s.url)}" rel="noopener">${esc(s.name)}</a>`
          : esc(s.name)) + (s.role ? `, ${esc(s.role)}` : '')).join(', ')}`
        : '')
      + '</p>',

    e.recording
      // youtube-nocookie, because a reader who came for a write-up did not ask
      // to be tracked by a third party to get one.
      ? `<div class="embed"><iframe src="https://www.youtube-nocookie.com/embed/${esc(e.recording)}"`
        + ` title="${esc(e.title)}" loading="lazy" allowfullscreen`
        + ` referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`
      : '',

    // The photos, where the community keeps them. A link rather than a
    // gallery: the album already exists somewhere people can browse it.
    e.album ? `<p class="album"><a href="${esc(e.album)}" rel="noopener">Photos from the day</a></p>` : '',

    // An upcoming event is read by somebody deciding whether to turn up, so
    // the practical facts come first and the invitation follows. A past one is
    // read by somebody deciding whether this community is worth their time, so
    // what happened leads.
    //
    // An external form wins when one is configured: a community mid-migration
    // should be able to point at the Google Form it already trusts rather than
    // be forced onto a funnel that has never run an event.
    e.upcoming && e.registrationUrl
      ? `<p class="cta"><a href="${esc(e.registrationUrl)}">Register for this event</a></p>`
      : (e.upcoming && e.registration ? registerForm(e, state) : ''),

    e.upcoming && e.agenda.length
      ? `<h2>Running order</h2>\n<ol class="agenda">${e.agenda.map((sl) => `<li>
${sl.at ? `<span class="at">${esc(sl.at)}</span>` : ''}
<span><strong>${esc(sl.title)}</strong>${sl.detail ? `<span class="detail">${esc(sl.detail)}</span>` : ''}</span>
</li>`).join('\n')}</ol>`
      : '',

    e.after.length
      ? `<h2>What happened</h2>\n${paragraphs(e.after)}`
      // Said plainly rather than hidden — but only for something that has
      // already happened. Telling a reader there is no write-up of an event
      // six weeks away is noise, and it makes an upcoming page look neglected
      // at exactly the moment it is doing its only job.
      : (e.past
        ? '<p class="pending">No write-up yet. This page still says only what the'
          + ' gathering promised beforehand — not what was argued, or what held up.</p>'
        : ''),

    e.before.length
      ? `<h2>${e.past ? 'What was promised' : 'About this event'}</h2>\n${paragraphs(e.before)}`
      : '',

    // The agenda belongs after the pitch once the event is over: by then it is
    // a record of what ran, not something anybody is planning around.
    !e.upcoming && e.agenda.length
      ? `<h2>Running order</h2>\n<ol class="agenda">${e.agenda.map((sl) => `<li>
${sl.at ? `<span class="at">${esc(sl.at)}</span>` : ''}
<span><strong>${esc(sl.title)}</strong>${sl.detail ? `<span class="detail">${esc(sl.detail)}</span>` : ''}</span>
</li>`).join('\n')}</ol>`
      : '',
    '</article>',
    footer(site),
  ].filter(Boolean).join('\n')

  return doc({
    title: `${e.title} — ${site.name}`,
    description: summarise(e),
    canonical,
    // The poster is what a link to this page looks like everywhere it gets
    // pasted — a group chat, a timeline, a DM. Absolute, because a preview is
    // built somewhere that has no idea what this page's origin was.
    image: absolute(e.poster, site),
    head: `<script type="application/ld+json">${ld(eventLd(e, site))}</script>`,
    body,
  })
}

/** The archive. */
export function archivePage(events, site) {
  const rows = indexOf(events).map((e) => `<li>
<a href="/events/${esc(e.slug)}">${esc(e.title)}</a>
<p><time datetime="${esc(e.start)}">${esc(readable(e.start))}</time> · ${esc(e.format)}${e.recording ? ' · recording' : ''}</p>
</li>`).join('\n')

  return doc({
    title: `Events — ${site.name}`,
    description: site.description,
    canonical: site.url ? `${site.url}/events` : null,
    body: [
      header(site),
      '<h1>Events</h1>',
      `<p class="meta">${events.length} gathering${events.length === 1 ? '' : 's'}`
        + `${site.city ? ` in ${esc(site.city)}` : ''}.</p>`,
      `<ol class="archive">${rows}</ol>`,
      footer(site),
    ].join('\n'),
  })
}

/** The front page. */
/**
 * The box that asks what to run next.
 *
 * ONE REQUIRED FIELD. The person worth hearing from here is the one who is not
 * already in the organisers' chat and has thirty seconds, and every extra
 * required box is a reason for exactly that person to leave. A name is worth
 * nothing if asking for it costs the suggestion.
 *
 * The reply is a plain sentence rather than a count or a list of what others
 * said. NOTHING SUBMITTED HERE IS EVER RENDERED PUBLICLY: a suggestion arrived
 * from somebody answering the organisers, not posting to an audience, and
 * showing it back would be a use they did not agree to — and would make the box
 * a target the moment it became a way to get words onto a page.
 */
function topicBox(state = {}) {
  const said = {
    ok: 'Thank you. That is on the list the organisers actually read.',
    error: 'That did not go through. Tell us the topic and try again.',
    too_many: 'That is a lot of suggestions from one place. Try again in a few minutes.',
  }[state.topic] || null

  return `<section id="suggest">
<h2>What should we run next?</h2>
<p class="lede">The programme is decided by whoever turns up to plan it, which is a
small group. If there is something you want a session on, put it here and it goes
on the list we work from.</p>
${said ? `<p class="said" role="status">${esc(said)}</p>` : ''}
<form class="register suggest" method="post" action="/#suggest">
<label for="sg-topic">The topic</label>
<textarea id="sg-topic" name="topic" rows="3" required maxlength="500"
  placeholder="Anything you would turn up for.">${esc(state.typedTopic || '')}</textarea>
<label for="sg-name">Your name <span class="opt">optional</span></label>
<input id="sg-name" name="name" type="text" autocomplete="name" maxlength="120">
<label for="sg-email">Email <span class="opt">optional</span></label>
<input id="sg-email" name="email" type="email" autocomplete="email" maxlength="200">
<p class="hint">Only so we can tell you if we run it, or ask whether you would
like to be the one talking about it. Leave both blank and the suggestion still
counts.</p>
<div class="trap" aria-hidden="true">
<label for="sg-website">Leave this empty</label>
<input id="sg-website" name="website" type="text" tabindex="-1" autocomplete="off">
</div>
<button type="submit">Send it</button>
</form>
</section>`
}

export function homePage(events, site, state = {}) {
  const next = nextUp(events)
  const recent = events.filter((e) => e.past).slice(0, 5)

  return doc({
    title: `${site.name}${site.city ? ` — ${site.city}` : ''}`,
    description: site.description,
    canonical: site.url || null,
    head: `<script type="application/ld+json">${ld({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: site.name,
      ...(site.url ? { url: site.url } : {}),
      description: site.description,
      ...(site.city ? { location: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: site.city } } } : {}),
      ...(site.organisers?.length ? { member: members(site.organisers) } : {}),
    })}</script>`,
    body: [
      header(site),
      `<h1>${esc(site.tagline || site.name)}</h1>`,
      site.description ? `<p>${esc(site.description)}</p>` : '',
      // The one thing an arriving visitor most likely came for. Given a box of
      // its own rather than a line in a list: a community site's job is the
      // invitation, and an invitation buried in an archive is not an invitation.
      next
        ? `<div class="next">
<p class="meta" style="margin:0 0 .35rem">Next gathering</p>
<a href="/events/${esc(next.slug)}">${esc(next.title)}</a>
<p class="meta" style="margin:.4rem 0 0">${esc(span(next))}${next.time ? ` · ${esc(next.time)}` : ''}`
          + `${next.venue ? ` · ${esc(next.venue)}` : ''}`
          + `${next.speakers.length ? ` · with ${esc(next.speakers.map((sp) => sp.name).join(' and '))}` : ''}</p>
</div>`
        : '',
      recent.length ? `<h2>Recently</h2>\n<ol class="archive">${recent.map((e) => `<li>
<a href="/events/${esc(e.slug)}">${esc(e.title)}</a>
<p><time datetime="${esc(e.start)}">${esc(readable(e.start))}</time> · ${esc(e.format)}</p>
</li>`).join('\n')}</ol>` : '',
      topicBox(state),
      footer(site),
    ].filter(Boolean).join('\n'),
  })
}

/**
 * The sitemap. Same job as the canonical tag: say where a page lives, once.
 *
 * Returns null without a configured site.url rather than guessing from the
 * request host. A sitemap full of the wrong origin is worse than no sitemap —
 * it actively tells a crawler that the preview deployment is the real site.
 */
export function sitemap(events, site) {
  if (!site.url) return null
  const entries = [
    { loc: site.url },
    { loc: `${site.url}/events` },
    // Each event carries the date it happened as lastmod. Paired with the
    // event object rather than recovered by index arithmetic — the arrays
    // were offset by the two fixed entries above, which is exactly the kind
    // of thing that stays correct until somebody adds a third.
    ...events.map((e) => ({ loc: `${site.url}/events/${e.slug}`, lastmod: e.end || e.start })),
  ]
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(({ loc, lastmod }) =>
    `<url><loc>${esc(loc)}</loc>${lastmod ? `<lastmod>${esc(lastmod)}</lastmod>` : ''}</url>`).join('\n')}
</urlset>`
}

// A clock time in the site's own zone. `utcOffset` is the one zone setting the
// site config carries; without it the time is UTC and says so, because a bare
// "6:40 pm" an hour or five out is worse than one labelled with its zone.
function clock(iso, utcOffset) {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(String(utcOffset || ''))
  const minutes = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
  const t = new Date(new Date(iso).getTime() + minutes * 60_000)
  const s = t.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' })
  return m ? s : `${s} UTC`
}

/**
 * A door pass: the page the link in a confirmation email opens.
 *
 * One job, done at arm's length in a queue: show a QR big enough for a phone
 * camera to read off another phone, with the name and the event under it so
 * the volunteer can see at a glance that it is the right person and the right
 * day. The QR arrives as SVG drawn on the server — no script, so a pass
 * opened on a flaky connection still renders, and it can be screenshotted.
 *
 * Never indexed. It is somebody's own page, and the link is the only way in.
 * `qr` is markup the QR library drew from a URL this server signed, and is the
 * one value here that is not escaped.
 */
export function passPage(e, site, { name, qr, checkedInAt = null, dayUrl = null }) {
  const at = checkedInAt ? clock(checkedInAt, site.utcOffset) : null
  return doc({
    noindex: true,
    title: `Your pass — ${e.title}`,
    description: `Door pass for ${e.title}.`,
    canonical: null,
    body: [
      header(site),
      `<section class="pass">
<p class="meta">Door pass</p>
<h1>${esc(e.title)}</h1>
<p class="lede"><time datetime="${esc(e.start)}">${esc(span(e))}</time>${e.time ? ` · ${esc(e.time)}` : ''}${e.venue ? ` · ${esc(e.venue)}` : ''}</p>
<div class="pass-qr" role="img" aria-label="Check-in code for ${esc(name)}">${qr}</div>
<p class="pass-name">${esc(name)}</p>
${at
    ? `<p class="said" role="status">You are checked in — since ${esc(at)}. Welcome.</p>`
    : '<p class="hint">Show this at the door and we will scan it. Giving your name works just as well, so a flat battery is not a problem.</p>'}
${e.talkCheckin && dayUrl ? `<p class="cta"><a href="${esc(dayUrl)}">Talks and ratings</a></p>` : ''}
</section>`,
      footer(site),
    ].filter(Boolean).join('\n'),
  })
}

/** What a crawler is told before it reads anything. */
export const robots = (site) => [
  'User-agent: *',
  'Allow: /',
  // The operational screens are not reading matter and must never appear in a
  // search result. They are credentialled, so this is tidiness rather than
  // security — but a volunteer finding /ops through Google is a bad surprise.
  ...['/api/', '/scan', '/ops', '/checkin', '/judge', '/print', '/team', '/feedback', '/certificate'].map((p) => `Disallow: ${p}`),
  ...(site.url ? ['', `Sitemap: ${site.url}/sitemap.xml`] : []),
].join('\n')
