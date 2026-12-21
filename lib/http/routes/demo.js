// The demo tour. Registered only when DEMO_MODE is set, and ahead of pages.js
// so it can take `/`.
//
// Written for somebody deciding whether to run their event on this, which means
// it leads with what the operational half does rather than with architecture.
// The credentials are real and minted at boot, so the page cannot describe a
// token that does not work — it reads them out of the running instance.
import { get, html, json } from '../router.js'
import { startDemo, demoSummary } from '../../demo.js'
import { isConfigured, sign, signScoped } from '../../badges.js'
import { screensFor } from '../../screens.js'

// The two screens whose credential IS the link. Built here from the running
// instance's own key, so the tour cannot advertise a link the server will
// reject — which is exactly what it did while BADGE_SECRET was unset: both
// entries pointed at bare paths, and every visitor who clicked one was told
// their link was invalid.
const signedLinks = ({ participant, unattached }) => {
  if (!isConfigured()) return null
  const link = (p, path) => (p
    ? `${path}?c=${encodeURIComponent(p.code)}&s=${signScoped('team', p.code)}`
    : null)
  return {
    feedback: participant ? `/feedback?c=${encodeURIComponent(participant.code)}&s=${sign(participant.code)}` : null,
    team: link(participant, '/team'),
    // Somebody with no team, so the link opens where every participant
    // actually starts rather than on a team that is already formed.
    forming: link(unattached, '/team'),
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

const SCREENS = [
  {
    href: '/ops',
    name: 'Operations',
    who: 'the person running the floor',
    what: 'Live counts per station, with the eligible population for each one. '
      + 'Meals divided by everyone who ever registered is how a finished dinner service reads as 41% '
      + 'and volunteers get sent to open a queue nobody is standing in.',
    needs: 'admin',
  },
  {
    href: '/scan',
    name: 'Scanner',
    who: 'a volunteer on a desk',
    what: 'Queues offline when the venue wifi fails, which it does at exactly the moment four hundred '
      + 'people arrive. Every refusal explains itself and none of them says turn anyone away.',
    needs: 'station',
  },
  {
    href: '/checkin',
    name: 'Check-in at the door',
    who: 'a volunteer at the door of a meetup or conference',
    what: 'A desk code, then the QR on a registrant\'s pass or two letters of their name. Both are '
      + 'first-class, because a flat battery or a confirmation lost to spam must never be why somebody '
      + 'waits. A second scan says when they arrived rather than refusing them.',
    needs: 'desk',
  },
  {
    href: '/register',
    name: 'Register',
    who: 'anyone, from a poster or a forwarded link',
    what: 'Two required fields. Every extra question on this page is asked of a thousand people to '
      + 'serve a decision you have not made yet, so the rest are optional and say so.',
    needs: null,
  },
  {
    key: 'forming',
    href: '/team',
    name: 'Forming a team',
    who: 'a participant who has just arrived',
    what: 'Where everyone starts. Joining comes before starting a team, because most people are the '
      + 'second or third member of one that exists — lead with "start a team" and you get four '
      + 'one-person teams with the same name. The code is six characters with no O, I or L in it, '
      + 'because it gets read aloud across a table in a noisy hall.',
    needs: null,
  },
  {
    key: 'team',
    href: '/team',
    name: 'Team page',
    who: 'a participant, on their phone, at 1am',
    what: 'The one screen participants write to. No account: the emailed link is the credential, and it '
      + 'is a different signature from the badge on their lanyard, because a badge spends two days face '
      + 'up on a table. Every keystroke is kept on the device before anything is sent.',
    needs: null,
  },
  {
    key: 'feedback',
    href: '/feedback',
    name: 'Feedback',
    who: 'a participant afterwards',
    what: 'Opened from a signed link rather than a login. Asking several hundred people to make an '
      + 'account to answer five questions is how you get a forty-response sample.',
    needs: null,
  },
  {
    href: '/judge',
    name: 'Judging',
    who: 'a judge, standing at a team\'s table',
    what: 'One team at a time, typed from the card on their table — a list of every team inline is '
      + 'how cards get filled in for the wrong table. The rubric\'s wording for the score in hand '
      + 'appears next to the buttons; the weights never do, because a judge who can see them starts '
      + 'scoring the total instead of the question.',
    needs: 'judge',
  },
  {
    href: '/print',
    name: 'Print',
    who: 'whoever is at the photocopier the night before',
    what: 'Badges with the QR the scanner reads, table cards, role cards and certificates. Paper has '
      + 'no undo, so it counts what it is about to make and refuses outright if the badges would be '
      + 'unscannable. Certificates go to people who checked in, not everyone who registered.',
    needs: 'admin',
  },
  {
    href: '/feedback/summary',
    name: 'Feedback summary',
    who: 'the organiser, after',
    what: 'What the answers say, against the population that could have answered rather than the '
      + 'number who did.',
    needs: 'admin',
    // Every event can ask for feedback, so the screen has to be told which.
    perEvent: true,
  },
]

// The conference day: links the visitor can open straight away. The pass and the crew links are
// the credentials, so each is a link, and the hall posters are what a QR on a door would carry.
function conferenceDay(c) {
  if (!c) return ''
  const a = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`
  const posters = c.posters.map((p) => `<li>${esc(p.name)}: ${a(p.in, 'IN poster code')} · ${a(p.out, 'OUT poster code')}</li>`).join('')
  return `<h2>The conference day</h2>
<p class="note">${esc(c.title)}: ${c.exampleAgenda ? "the example agenda (your own agenda is never used in the demo)" : 'the agenda from the config'}, ${esc(c.pass.name)}'s pass, and a day of invented scans and ratings. A poster code opens the day app; with a pass saved on the phone it checks in.</p>
<article><h3>${a(c.pass.url, 'The demo pass')} <span class="tag">signed link</span></h3><p>${esc(c.pass.name)}'s pass, the QR a volunteer scans at the door.</p></article>
<article><h3>${a(c.day, 'The day app')} <span class="tag">signed link</span></h3><p>The agenda, the talks checked in to, ratings, and "I was missed".</p></article>
<article><h3>${a(c.hallCrew, 'Hall crew link')} <span class="tag">crew link</span></h3><p>What a hall manager opens: the hall's session, Start and End, and its scan counts.</p></article>
<article><h3>${a(c.controlCrew, 'Control crew link')} <span class="tag">crew link</span></h3><p>Every hall at once, and which ones need a nudge.</p></article>
<article><h3>Hall poster codes</h3><ul>${posters}</ul></article>`
}

// Three short walks, one per kind of event, in the order somebody would meet the screens: what
// the public sees, the day itself, then what the organiser reads afterwards. Every link is one
// the page already advertises further down; a step with nothing to link (a feature off, a
// credential not minted) is left out rather than shown dead.
function tours({ events, credentials, links }) {
  const a = (href, text, note) => (href ? `<li><a href="${esc(href)}">${esc(text)}</a>${note ? ` <span class="note">${esc(note)}</span>` : ''}</li>` : '')
  const c = credentials.conference
  const first = (type) => events.find((e) => e.type === type)
  const walk = (type, steps) => {
    const e = first(type)
    if (!e) return ''
    return `<article id="tour-${esc(type)}">
      <h3>${esc(type[0].toUpperCase() + type.slice(1))}: ${esc(e.title)}</h3>
      <ol>${steps(e).join('')}</ol>
    </article>`
  }
  const eventPage = (e) => a(`/events/${encodeURIComponent(e.slug)}`, 'The event page', 'what the public sees')
  const report = (e) => a(`/demo/report?event=${encodeURIComponent(e.slug)}`, 'The report', 'every figure with its denominator')
  const desk = (e) => (credentials.desks || []).find((d) => d.event === e.slug)
  return `<h2>Three tours</h2>
<p class="note">One walk per kind of event. Each ends at the report the organiser reads afterwards.</p>
${walk('meetup', (e) => [
    eventPage(e),
    e.modules?.registration ? a('/register', 'Register', 'two required fields') : '',
    desk(e) ? a('/checkin', 'The door', `paste desk code ${desk(e).code}`) : '',
    report(e),
  ])}
${walk('conference', (e) => [
    eventPage(e),
    a(c?.pass.url, 'The pass', `${c?.pass.name}'s QR, as a volunteer scans it`),
    a(c?.day, 'The day app', c?.toRate ? `agenda, talks checked in to, and rating: ${c.toRate === 1 ? 'one talk is left to rate' : `${c.toRate} talks are left to rate`} on this pass, so open a talk's card and rate it` : 'agenda, talks checked in to, ratings'),
    a(c?.hallCrew, 'The hall crew app', 'Start and End, and the hall\'s counts'),
    a(c?.controlCrew, 'The control crew app', 'every hall at once'),
    a(c?.certificate, 'A certificate', 'a PDF, from the signed link an email would carry'),
    report(e),
  ])}
${walk('hackathon', (e) => [
    eventPage(e),
    a(links?.forming, 'Forming a team', 'where a participant starts'),
    a(links?.team, 'A team page', 'the emailed link is the credential'),
    credentials.judge ? a('/judge', 'Judging', `paste judge code ${credentials.judge.code}`) : '',
    a('/ops', 'Operations', 'paste the admin token below'),
    report(e),
  ])}`
}

function page({ summary, credentials, event, events = [] }) {
  const links = signedLinks(credentials)
  // Every count carries its denominator: checked in OF registered.
  const eventRows = events.map((e) => {
    const reg = summary.registered?.[e.slug] || 0
    const ins = summary.checkedIn?.[e.slug] || 0
    const door = e.slug === credentials.event
      ? `${reg} registered; ${summary.participants} participants on the roster`
      : `${ins} of ${reg} registered checked in`
    return { ...e, door }
  })
  const eventList = eventRows.map((e) => `
    <article>
      <h3><a href="/events/${esc(encodeURIComponent(e.slug))}">${esc(e.title)}</a> <span class="tag">${esc(e.type)}</span></h3>
      <p class="who">${esc(e.start)}</p>
      <p>${esc(e.door)}</p>
    </article>`).join('')
  // Only screens some event switches on: a switched-off feature's screen is a
  // 404, and the tour should not advertise one.
  const on = new Set(screensFor(events))
  const rows = SCREENS.filter((s) => on.has(s.href)).map((s) => {
    // A signed screen gets a working link or none at all. Linking to the bare
    // path is worse than omitting it: the visitor believes they have seen the
    // screen and what they have actually seen is its error state.
    const href = s.key ? links?.[s.key]
      : s.perEvent && credentials.event ? `${s.href}?event=${encodeURIComponent(credentials.event)}`
        : s.href
    const title = href
      ? `<a href="${esc(href)}">${esc(s.name)}</a>`
      : esc(s.name)
    const tag = s.needs
      ? `<span class="tag">${s.needs} token</span>`
      : `<span class="tag open">${s.key ? 'signed link' : 'no token'}</span>`
    return `
    <article>
      <h3>${title} ${tag}</h3>
      <p class="who">For ${esc(s.who)}</p>
      <p>${esc(s.what)}</p>
      ${s.key && !href ? '<p class="who">Set BADGE_SECRET to enable this screen.</p>' : ''}
    </article>`
  }).join('')

  const creds = [
    ['Admin token', credentials.admin, 'Opens everything. In a real event this is one value in the environment.'],
    ['Station token — check-in', credentials.station?.token, 'Records check-in scans and nothing else.'],
    ['Station token — lunch', credentials.lunch?.token, 'Records lunch scans and nothing else.'],
    ['Judge code', credentials.judge?.code, 'Submits that judge\'s own scorecards.'],
    ...(credentials.desks || []).map((d) => [`Desk code — ${d.title}`, d.code, 'Checks people in at this event\'s door and reads its names, nothing else.']),
  ].filter(([, v]) => v).map(([k, v, note]) => `
    <tr><th>${esc(k)}</th><td><code>${esc(v)}</code></td><td class="note">${esc(note)}</td></tr>`).join('')

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>community-agent — live demo</title>
<style>
  :root{--ink:#17191c;--ink2:#4b5058;--muted:#7a808a;--line:#e3e3dd;--ground:#fbfbf9;--accent:#26415e;--surface:#f2f2ec}
  @media (prefers-color-scheme:dark){:root{--ink:#e9e9e5;--ink2:#a8aeb6;--muted:#828992;--line:#2a2e35;--ground:#14161a;--accent:#9cbee2;--surface:#1b1e23}}
  *{box-sizing:border-box}
  body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.6 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  .wrap{max-width:47rem;margin:0 auto;padding:3.5rem 1.25rem 5rem}
  .eyebrow{font:600 .7rem/1 ui-monospace,Menlo,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
  h1{font-size:clamp(1.7rem,5vw,2.4rem);line-height:1.15;letter-spacing:-.02em;margin:.6rem 0 .4rem}
  .deck{font-size:1.1rem;color:var(--ink2);margin:0 0 1.6rem}
  .banner{background:var(--surface);border-left:3px solid var(--accent);padding:.9rem 1.1rem;border-radius:0 6px 6px 0;margin:0 0 2rem;font-size:.95rem}
  h2{font-size:1.15rem;margin:2.4rem 0 .2rem;padding-top:1.4rem;border-top:1px solid var(--line)}
  article{padding:1rem 0;border-bottom:1px solid var(--line)}
  article h3{margin:0;font-size:1rem}
  article h3 a{color:var(--accent);text-decoration:none}
  article h3 a:hover{text-decoration:underline}
  .who{margin:.15rem 0 .35rem;color:var(--muted);font-size:.85rem}
  article p{margin:0;color:var(--ink2);font-size:.94rem}
  .tag{font:600 .62rem/1.6 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;
       background:var(--surface);color:var(--muted);padding:.15rem .45rem;border-radius:3px;margin-left:.4rem;vertical-align:middle}
  .tag.open{color:var(--accent)}
  table{width:100%;border-collapse:collapse;margin:.6rem 0 0;font-size:.9rem}
  th,td{text-align:left;padding:.55rem .5rem;border-bottom:1px solid var(--line);vertical-align:top}
  th{width:11rem;font-weight:600;color:var(--ink2)}
  code{font-family:ui-monospace,Menlo,monospace;font-size:.85em;background:var(--surface);padding:.12em .4em;border-radius:3px;word-break:break-all}
  .note{color:var(--muted);font-size:.85em}
  .stats{display:flex;gap:1.6rem;flex-wrap:wrap;margin:.4rem 0 0;padding:0;list-style:none}
  .stats li{font-size:.9rem;color:var(--ink2)}
  .stats b{display:block;font:600 1.3rem/1.2 ui-monospace,Menlo,monospace;color:var(--ink)}
  footer{margin-top:2.6rem;padding-top:1.3rem;border-top:1px solid var(--line);color:var(--muted);font-size:.86rem}
  a{color:var(--accent)}
</style></head><body><div class="wrap">

<p class="eyebrow">community-agent · live demo</p>
<h1>Run your community's events with an agent alongside you</h1>
<p class="deck">Meetups, conferences and hackathons from one config: registration, the door, and for a hackathon everything through judging.</p>

<div class="banner">
  <strong>Everything here is invented.</strong> ${esc(String(eventRows.length))} events, ${esc(String(summary.teams))} hackathon teams
  and ${esc(String(summary.scans))} badge scans, generated at start-up. No participant of any real event appears.
  The database is Postgres compiled to WebAssembly, running inside this process — so
  <strong>anything you change resets by itself</strong> and there is nothing here to break.
</div>

${tours({ events, credentials, links })}

<h2>The events</h2>
<p class="note">One config, every kind of gathering. Each page below is what the public sees.</p>
${eventList}

<h2>What to look at</h2>
${rows}

${conferenceDay(credentials.conference)}

<h2>Credentials</h2>
<p class="note">Paste these when a screen asks. They are minted fresh each time this instance starts, so the ones below are the ones that work right now.</p>
<table>${creds}</table>

<h2>What it is</h2>
<p>The screens above are configured for <strong>${esc(event)}</strong>. The three credential kinds above are deliberately separate:
volunteers hold station tokens on their own phones for two days, and a token that could delete a registration
would mean twenty people carrying the keys to the event in their pockets.</p>
<p>The designs come from a 1,031-registration event; this implementation is a clean-room rebuild that has run
none. That distinction is in the README and is staying there.</p>

<footer>
  <a href="https://github.com/s1dd4rth/community-agent">Source</a> · MIT ·
  <a href="/api/demo/state">machine-readable state</a>
</footer>
</div></body></html>`
}

// The screens below the event list are the hackathon's, so the page names the
// one hackathon-shaped event if there is exactly one, and the community
// otherwise.
async function demoEvents() {
  const { loadConfig } = await import('../../config.js')
  const { pickEvent, getEvent, listEvents } = await import('../../events.js')
  const config = await loadConfig()
  const picked = pickEvent(config, null, 'teams')
  return {
    event: picked.slug ? getEvent(config, picked.slug).title : config.site.name,
    events: listEvents(config).map(({ slug, title, type, start, modules }) => ({ slug, title, type, start, modules })),
  }
}

async function landing() {
  const { sql, credentials } = await startDemo()
  return html(page({ summary: await demoSummary(sql), credentials, ...(await demoEvents()) }))
}

get('/', landing)

// Same page under an explicit path, so a link survives `/` being handed back to
// the scanner in a non-demo deployment.
get('/demo', landing)

// The post-event report as text, so the demo can show what `community-agent report` prints
// without a command line. The same builder as the CLI; names, addresses and comments are never
// in it, so it needs no credential. An event the config does not name is the usual 404.
get('/demo/report', async (_req, url) => {
  await startDemo()
  const { loadConfig } = await import('../../config.js')
  const { listEvents } = await import('../../events.js')
  const { buildReport, toMarkdown } = await import('../../report.js')
  const event = listEvents(await loadConfig()).find((e) => e.slug === url.searchParams.get('event'))
  if (!event) return json({ ok: false, error: 'not_found' }, 404)
  const text = toMarkdown(await buildReport(event.slug, { event }))
  return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
})

get('/api/demo/state', async () => {
  const { sql, credentials } = await startDemo()
  return json({ ok: true, demo: true, ...(await demoSummary(sql)), credentials })
})
