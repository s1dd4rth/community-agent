import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readSite } from '../lib/site.js'
import { esc, eventPage, archivePage, homePage, sitemap, robots, summarise } from '../lib/http/render.js'

const CONFIG = {
  site: {
    name: 'Riverside Makers',
    tagline: 'Product sense is not a job title.',
    description: 'A community in Your City for people who build products.',
    url: 'https://example.org',
    city: 'Your City',
    subscribeUrl: 'https://groups.google.com/g/the-product-space/',
  },
  events: [
    {
      slug: 'what-testing-is-for',
      title: 'What testing is actually for',
      start: '2025-11-30',
      format: 'workshop',
      venue: 'The Old Library',
      city: 'Your City',
      speakers: [{ name: 'C. Speaker', url: 'https://www.linkedin.com/in/c-speaker', role: 'Co-founder, The Old Library' }],
      before: ['Are your teams burning out?'],
    },
    {
      slug: 'first-gathering',
      title: 'The first one',
      start: '2025-09-20',
      end: '2025-09-21',
      format: 'camp',
      recording: 'qjURDNwwJP4',
      after: ['We argued about whether a camp scales.'],
    },
  ],
}

const { site, events } = readSite(CONFIG, '2026-08-25')
const written = events.find((e) => e.slug === 'what-testing-is-for')
const camp = events.find((e) => e.slug === 'first-gathering')

test('every page is a real document, not a shell', () => {
  // The whole reason this module exists. The SPA answers every path with the
  // same empty <div id="root"> and the same <title>, which is eighteen copies
  // of one blank page to anything that does not run JavaScript.
  for (const [name, page] of [
    ['event', eventPage(written, site)],
    ['archive', archivePage(events, site)],
    ['home', homePage(events, site)],
  ]) {
    assert.match(page, /^<!doctype html>/, name)
    assert.doesNotMatch(page, /<div id="root">/, `${name} must not be the app shell`)
    assert.doesNotMatch(page, /<script type="module"/, `${name} must not need JavaScript to read`)
  }
})

test('the words are actually in the HTML', () => {
  const page = eventPage(written, site)
  assert.match(page, /What testing is actually for/)
  assert.match(page, /Are your teams burning out\?/)
  assert.match(page, /C. Speaker/)
  assert.match(page, /30 November 2025/)
})

test('nothing interpolated escapes into markup', () => {
  // THE TEST THE HEADER COMMENT PROMISES. Assembling HTML by hand throws away
  // the escaping React gave content.js for free, and the failure is invisible:
  // a page with an injected script still contains all the right words and
  // passes every test that checks for them.
  const XSS = '"><script>alert(1)</script><b foo="'
  const nasty = readSite({
    site: {
      name: XSS, tagline: XSS, description: XSS, city: XSS,
      url: 'https://example.org', subscribeUrl: XSS,
    },
    events: [{
      slug: 'nasty', title: XSS, start: '2025-01-01', format: 'workshop',
      venue: XSS, before: [XSS], after: [XSS], summary: XSS,
      speakers: [{ name: XSS, url: XSS, role: XSS }],
    }],
  }, '2026-08-25')

  for (const [name, page] of [
    ['event', eventPage(nasty.events[0], nasty.site)],
    ['archive', archivePage(nasty.events, nasty.site)],
    ['home', homePage(nasty.events, nasty.site)],
  ]) {
    assert.doesNotMatch(page, /<script>alert\(1\)<\/script>/, `${name} rendered an injected script tag`)
    assert.match(page, /&lt;script&gt;/, `${name} should show the text, escaped`)
    // The attribute break-out half: a bare `"` inside content="…" ends the
    // attribute, and everything after it becomes markup.
    assert.doesNotMatch(page, /content="[^"]*"><script/, `${name} broke out of an attribute`)
  }

  // And the structured data, where JSON.stringify is not enough on its own: a
  // literal </script> inside the JSON closes the block early.
  const ldBlock = eventPage(nasty.events[0], nasty.site).match(/application\/ld\+json">([\s\S]*?)<\/script>/)[1]
  assert.doesNotMatch(ldBlock, /<\/script>/)
  assert.doesNotMatch(ldBlock, /<script>/)
  assert.ok(JSON.parse(ldBlock.replace(/\\u003c/g, '<')), 'the ld+json must still parse')
})

test('esc covers attributes, not just element text', () => {
  assert.equal(esc('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;')
  assert.equal(esc("it's"), 'it&#39;s')
  assert.equal(esc('a & b'), 'a &amp; b')
  assert.equal(esc(null), '')
  assert.equal(esc(undefined), '')
})

test('every page names one canonical URL', () => {
  // Two hops and an insecure middle one is what this replaces. Everything that
  // names the site absolutely reads site.url, so there is one place to be wrong.
  assert.match(eventPage(written, site), /<link rel="canonical" href="https:\/\/example\.org\/events\/what-testing-is-for">/)
  assert.match(archivePage(events, site), /canonical" href="https:\/\/example\.org\/events"/)
  assert.match(homePage(events, site), /canonical" href="https:\/\/example\.org"/)
})

test('an event states what it was, in a form a crawler reads', () => {
  const block = JSON.parse(eventPage(written, site).match(/application\/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(block['@type'], 'Event')
  assert.equal(block.name, 'What testing is actually for')
  assert.equal(block.startDate, '2025-11-30')
  assert.equal(block.location.name, 'The Old Library')
  assert.equal(block.location.address.addressLocality, 'Your City')
  assert.equal(block.performer[0].name, 'C. Speaker')
  assert.equal(block.performer[0].sameAs, 'https://www.linkedin.com/in/c-speaker')
  assert.equal(block.organizer.name, 'Riverside Makers')
  // Never guessed. A past gathering has no attendance mode, and asserting the
  // wrong one is worse than saying nothing.
  assert.equal(block.eventStatus, undefined)
  assert.equal(block.eventAttendanceMode, undefined)
})

test('a two-day event carries its end date, a one-day event does not', () => {
  const two = JSON.parse(eventPage(camp, site).match(/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(two.endDate, '2025-09-21')
  assert.match(eventPage(camp, site), /20 September 2025 – 21 September 2025/)

  const one = JSON.parse(eventPage(written, site).match(/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(one.endDate, undefined)
})

test('a missing write-up is stated, not hidden', () => {
  // A page that quietly stops after the invitation reads as finished. Saying
  // the other half is missing is what makes the gap visible to the people who
  // could close it.
  assert.match(eventPage(written, site), /No write-up yet/)
  assert.doesNotMatch(eventPage(camp, site), /No write-up yet/)
  assert.match(eventPage(camp, site), /What happened/)
  assert.match(eventPage(camp, site), /whether a camp scales/)
})

test('a recording embeds without handing the reader to a tracker', () => {
  const page = eventPage(camp, site)
  assert.match(page, /youtube-nocookie\.com\/embed\/qjURDNwwJP4/)
  assert.match(page, /loading="lazy"/)
  // Checked as an ELEMENT, not as the word: the inlined stylesheet has an
  // `.embed iframe` rule on every page, so /iframe/ matches even where there
  // is no player at all.
  assert.doesNotMatch(eventPage(written, site), /<iframe/, 'no recording, no player')
})

test('the summary prefers what happened over what was promised', () => {
  const long = 'We argued about whether a camp scales past thirty people, and nobody landed it.'
  assert.equal(summarise({ ...camp, after: [long] }), long)
  assert.equal(summarise({ ...written, before: [], after: [], summary: 'Stated.' }), 'Stated.')
})

test('the summary skips a display subtitle for a real sentence', () => {
  // "What testing is actually for 🪴" is the first paragraph of the migrated page and is
  // useless as a search-result description — it repeats the title. The next
  // paragraph that reads like a sentence is the one worth showing.
  const e = { ...written, after: [], before: [
    'What testing is actually for 🪴',
    'A One-Day Immersive Workshop at The Old Library',
    'Nature has been building self-sustaining, waste-free and resilient systems for billions of years.',
  ] }
  assert.match(summarise(e), /^Nature has been building/)
})

test('a long summary is cut on a word boundary, not mid-word', () => {
  const e = { ...written, after: [], before: [`${'word '.repeat(60)}end.`] }
  const s = summarise(e)
  assert.ok(s.length <= 161, `${s.length} is too long for a result snippet`)
  assert.match(s, /…$/)
  assert.doesNotMatch(s, /\s…$/, 'trailing space before the ellipsis')
})

test('the archive lists every event, newest first', () => {
  const page = archivePage(events, site)
  assert.ok(page.indexOf('what-testing-is-for') < page.indexOf('first-gathering'), 'newest first')
  assert.match(page, /2 gatherings in Your City/)
})

test('the sitemap names every page once, with the real origin', () => {
  const xml = sitemap(events, site)
  assert.match(xml, /xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"/)
  assert.equal((xml.match(/<loc>/g) || []).length, 4, 'home, archive, and both events')
  assert.match(xml, /<loc>https:\/\/example\.org\/events\/what-testing-is-for<\/loc><lastmod>2025-11-30<\/lastmod>/)
  // A two-day event's lastmod is the day it ENDED.
  assert.match(xml, /first-gathering<\/loc><lastmod>2025-09-21<\/lastmod>/)

  // Without a configured origin it refuses rather than guessing: a sitemap full
  // of the wrong host tells a crawler the preview deployment is the real site.
  assert.equal(sitemap(events, { ...site, url: null }), null)
})

test('robots keeps the operational screens out of the index', () => {
  const r = robots(site)
  for (const p of ['/api/', '/scan', '/ops', '/judge', '/print']) {
    assert.match(r, new RegExp(`Disallow: ${p.replace('/', '\\/')}`), p)
  }
  assert.match(r, /Sitemap: https:\/\/example\.org\/sitemap\.xml/)
  assert.doesNotMatch(robots({}), /Sitemap:/, 'no origin, no sitemap line')
})

// ── an event that has not happened yet ──────────────────────────────────────
// A different reader with a different question. The archive is read by somebody
// deciding whether this community is worth their time; an upcoming page is read
// by somebody deciding whether to turn up on a Saturday.

const UPCOMING = readSite({
  site: {
    name: 'Riverside Makers', url: 'https://example.org',
  },
  events: [{
    slug: 'driving-digital', title: 'Driving Digital in Traditional Spaces',
    start: '2026-10-10', format: 'panel', attendance: 'offline', city: 'Your City',
    registrationUrl: 'https://example.org/register',
    speakers: [{ name: 'Manoj Kumar Venkataramanan' }, { name: 'Senduran GK' }],
    before: ['Product management looks completely different when technology is the enabler.'],
    agenda: [
      { at: '00:00 – 00:15', title: 'Welcome and context setting', detail: 'Speaker introductions.' },
      { at: '01:15 – 01:30', title: 'Audience Q&A' },
    ],
  }],
}, '2026-08-26')
const soon = UPCOMING.events[0]

test('an upcoming event is not nagged about a missing write-up', () => {
  // Telling a reader there is no write-up of an event six weeks away is noise,
  // and it makes the page look neglected at the moment it is doing its only job.
  const page = eventPage(soon, UPCOMING.site)
  assert.doesNotMatch(page, /No write-up yet/)
  assert.match(page, /About this event/)
  assert.doesNotMatch(page, /What was promised/, 'past tense belongs to past events')
})

test('an upcoming event leads with the way in', () => {
  const page = eventPage(soon, UPCOMING.site)
  assert.match(page, /Register for this event/)
  // The running order is something people plan around beforehand, so it comes
  // before the pitch — and after it, once the event is only a record.
  assert.ok(page.indexOf('Running order') < page.indexOf('About this event'))
  assert.match(page, /Welcome and context setting/)
  assert.match(page, /00:00 – 00:15/)
  // A slot with no detail must not render an empty element.
  assert.doesNotMatch(page, /<span class="detail"><\/span>/)
})

test('attendance mode is stated, never inferred from a venue', () => {
  const block = JSON.parse(eventPage(soon, UPCOMING.site).match(/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(block.eventAttendanceMode, 'https://schema.org/OfflineEventAttendanceMode')
  // Set only for something still ahead: a past gathering has no meaningful
  // status and asserting one is worse than silence.
  assert.equal(block.eventStatus, 'https://schema.org/EventScheduled')
  assert.equal(JSON.parse(eventPage(written, site).match(/ld\+json">([\s\S]*?)<\/script>/)[1]).eventStatus, undefined)

  // An event whose config says nothing claims nothing.
  const silent = readSite({ site: { url: 'https://x.org' }, events: [{ slug: 'q', title: 'Q', start: '2027-01-01' }] }, '2026-08-26')
  const b = JSON.parse(eventPage(silent.events[0], silent.site).match(/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(b.eventAttendanceMode, undefined)
  assert.equal(b.location, undefined)
})

test('a bad attendance value is ignored, and the event survives', () => {
  const out = readSite({ events: [{ slug: 'q', title: 'Q', start: '2027-01-01', attendance: 'hybrid-ish' }] })
  assert.equal(out.events.length, 1)
  assert.equal(out.events[0].attendance, null)
  assert.match(out.problems.join(' '), /attendance/)
})

test('the front page puts the next gathering where it can be seen', () => {
  // A community site's job is the invitation, and an invitation buried in an
  // archive is not an invitation.
  const page = homePage(UPCOMING.events, UPCOMING.site)
  assert.match(page, /Next gathering/)
  assert.match(page, /Driving Digital in Traditional Spaces/)
  assert.match(page, /with Manoj Kumar Venkataramanan and Senduran GK/)
  // With nothing scheduled the box is absent rather than empty.
  assert.doesNotMatch(homePage(events, site), /Next gathering/)
})

test('an agenda with no clock time is still an agenda', () => {
  // The announcement said "[Insert Time]". An agenda in offsets from the door
  // is publishable; refusing to render it until somebody fills in a start time
  // would hold the page hostage to a field nobody has decided yet.
  assert.equal(soon.time, null)
  const block = JSON.parse(eventPage(soon, UPCOMING.site).match(/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(block.startDate, '2026-10-10', 'a date with no invented time on it')
  assert.match(eventPage(soon, UPCOMING.site), /01:15 – 01:30/)
})

// ── the poster, the card, and the price ──────────────────────────────────────

const PRICED = readSite({
  site: {
    name: 'Riverside Makers', url: 'https://example.org', currency: 'INR',
  },
  events: [
    { slug: 'paid', title: 'Paid', start: '2027-01-01', price: 650, poster: '/posters/paid.png' },
    { slug: 'free', title: 'Free', start: '2027-01-02', price: 0 },
    { slug: 'unsaid', title: 'Unsaid', start: '2027-01-03' },
  ],
}, '2026-08-25')
const priced = (slug) => eventPage(PRICED.events.find((e) => e.slug === slug), PRICED.site)

test('a poster becomes an absolute og:image', () => {
  // Relative would resolve against nothing: a preview is built by a crawler or
  // a chat client that has no idea what this page's origin was.
  const page = priced('paid')
  assert.match(page, /<meta property="og:image" content="https:\/\/example\.org\/posters\/paid\.png">/)
  assert.match(page, /<meta name="twitter:image"/)
})

test('WITHOUT AN IMAGE THE CARD IS NOT A LARGE-IMAGE CARD', () => {
  // This platform asked for summary_large_image unconditionally and had no
  // field to fill it, so every shared link rendered as a large empty box with
  // a title underneath. Claiming a picture you do not have is worse than
  // claiming a smaller card.
  const page = priced('unsaid')
  assert.doesNotMatch(page, /og:image/)
  assert.match(page, /<meta name="twitter:card" content="summary">/)
  assert.match(priced('paid'), /<meta name="twitter:card" content="summary_large_image">/)
})

test('a price is on the page and in the structured data, free included', () => {
  assert.match(priced('paid'), /INR 650/)
  assert.match(priced('paid'), /"price":"650"/)
  assert.match(priced('paid'), /"priceCurrency":"INR"/)
  // The case a truthiness test would have dropped.
  assert.match(priced('free'), /Free/)
  assert.match(priced('free'), /"price":"0"/)
})

test('no price recorded publishes no offer at all', () => {
  const page = priced('unsaid')
  assert.doesNotMatch(page, /"offers"/, 'silence must not become "free"')
  assert.doesNotMatch(page, /"priceCurrency"/)
})

test('a price with no currency is not published as a bare number', () => {
  // "650" is a different fact in rupees, dollars and yen.
  const noCur = readSite({
    site: { name: 'X', url: 'https://example.org' },
    events: [{ slug: 'p', title: 'P', start: '2027-01-01', price: 650 }],
  }, '2026-08-25')
  const page = eventPage(noCur.events[0], noCur.site)
  assert.doesNotMatch(page, /"offers"/)
  assert.doesNotMatch(page, /650/)
})

test('who runs this is stated on the homepage and on every event page', () => {
  // WHY THIS IS STRUCTURED DATA AND NOT A LINK IN THE FOOTER.
  //
  // Organisers commonly run a second site of their own, and the obvious move is
  // to template a link to it onto every event page. That is a link scheme: N
  // identical cross-domain links between two properties the same person owns,
  // placed for ranking rather than for a reader. It earns nothing and risks
  // something.
  //
  // The legitimate version says the same true thing without a link. The
  // organizer is an Organization whose members are named people, each carrying
  // their own URL and profiles, so a crawler can resolve the person as one
  // entity from ANY page it lands on. For an archive of events, the page
  // somebody arrives on is almost never the homepage.
  const withPeople = readSite({
    site: {
      name: 'Riverside Makers',
      url: 'https://riverside.example',
      organisers: [
        { name: 'Ada', role: 'Convenor', url: 'https://ada.example', sameAs: ['https://www.linkedin.com/in/ada'] },
        { name: 'Grace' },
      ],
    },
    events: [{ slug: 'g', title: 'G', start: '2025-01-01' }],
  }, '2026-08-27')

  const eventLd = JSON.parse(eventPage(withPeople.events[0], withPeople.site)
    .match(/application\/ld\+json">([\s\S]*?)<\/script>/)[1])
  const homeLd = JSON.parse(homePage(withPeople.events, withPeople.site)
    .match(/application\/ld\+json">([\s\S]*?)<\/script>/)[1])

  for (const [where, org] of [['event', eventLd.organizer], ['home', homeLd]]) {
    assert.equal(org.name, 'Riverside Makers', where)
    assert.equal(org.member.length, 2, where)

    // The Role carries what somebody does. A bare member: { Person } is valid
    // schema and cannot say Convenor, which is the part worth asserting.
    assert.equal(org.member[0]['@type'], 'OrganizationRole', where)
    assert.equal(org.member[0].roleName, 'Convenor', where)
    assert.equal(org.member[0].member.url, 'https://ada.example', where)
    assert.deepEqual(org.member[0].member.sameAs, ['https://www.linkedin.com/in/ada'], where)

    // No role is not an empty role: the person is stated directly rather than
    // wrapped in a Role that names nothing.
    assert.equal(org.member[1]['@type'], 'Person', where)
    assert.equal(org.member[1].name, 'Grace', where)
    assert.equal(org.member[1].sameAs, undefined, where)
  }

  // And it stays structured data: no visible link to the organiser's own site
  // appears in the page body, which is the whole distinction being drawn.
  const body = eventPage(withPeople.events[0], withPeople.site).split('application/ld+json')[1].split('</script>')[1]
  assert.equal(body.includes('ada.example'), false)
})

test('a community that names no organisers says nothing about members', () => {
  // An absent fact is absent, not an empty list. `member: []` asserts that this
  // organisation demonstrably has no people in it.
  const ld = JSON.parse(homePage(events, site).match(/application\/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(ld.member, undefined)
  const ev = JSON.parse(eventPage(events[0], site).match(/application\/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.equal(ev.organizer.member, undefined)
})

test('an album is a link on the event page, and absent leaves no trace', () => {
  const out = readSite({
    site: { name: 'X', url: 'https://example.org' },
    events: [
      { slug: 'with', title: 'With', start: '2025-01-01', album: 'https://photos.example.org/with' },
      { slug: 'without', title: 'Without', start: '2025-01-02' },
    ],
  }, '2026-08-25')
  const page = (slug) => eventPage(out.events.find((e) => e.slug === slug), out.site)
  assert.match(page('with'), /<a href="https:\/\/photos\.example\.org\/with" rel="noopener">Photos from the day<\/a>/)
  assert.doesNotMatch(page('without'), /Photos from the day/)
  assert.equal(out.events.find((e) => e.slug === 'with').type, 'meetup', 'type defaults to meetup')
})

test('an object agenda renders as a running order derived from its sessions', () => {
  const site = readSite({
    site: { name: 'Riverside Makers', url: 'https://example.org' },
    events: [{
      slug: 'riverside-conf-27', type: 'conference', title: 'Riverside Conf 2027', start: '2027-04-17',
      agenda: {
        halls: [{ key: 'main', name: 'Main Hall' }, { key: 'studio', name: 'Studio' }],
        sessions: [
          { hall: 'studio', start: '10:00', end: '10:45', title: 'Second talk' },
          { hall: 'main', start: '09:30', end: '10:00', title: 'Welcome' },
          { hall: 'main', start: '10:45', end: '11:15', title: 'Tea', kind: 'break' },
        ],
      },
    }],
  }, '2027-03-01')
  const e = site.events[0]
  assert.deepEqual(e.agenda.map((a) => a.title), ['Welcome', 'Second talk', 'Tea'])
  assert.equal(e.agenda[0].at, '09:30 – 10:00')
  assert.equal(e.agenda[1].detail, 'Studio')
  const page = eventPage(e, site.site)
  assert.match(page, /Running order/)
  assert.match(page, /Second talk/)
  assert.match(page, /Tea/)
})

test('one hall adds no hall name to the running order', () => {
  const site = readSite({
    site: { name: 'Riverside Makers', url: 'https://example.org' },
    events: [{
      slug: 'one-hall', title: 'One Hall', start: '2027-04-17',
      agenda: { halls: [{ key: 'main', name: 'Main Hall' }], sessions: [{ hall: 'main', start: '09:30', end: '10:00', title: 'Welcome' }] },
    }],
  }, '2027-03-01')
  assert.equal(site.events[0].agenda[0].detail, null)
})
