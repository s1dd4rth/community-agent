import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readSite, coverage, nextUp, indexOf, youtubeId, FORMATS, RESERVED } from '../lib/site.js'

const one = (e, today) => readSite({ site: { events: [e] } }, today)
const ok = (e, today) => one(e, today).events[0]

const GARDEN = { slug: 'what-testing-is-for', title: 'What testing is actually for', start: '2025-11-30', format: 'workshop' }

test('never throws, whatever is in it', () => {
  // Same argument content.js makes. A malformed entry for a webinar in 2023
  // must not be able to stop the server booting on the morning of the event
  // that is happening today.
  const horrors = [
    undefined, null, 'a string', 42, [], { site: null }, { site: { events: 'no' } },
    { site: { events: [null, undefined, 0, 'x', []] } },
    { site: { events: [{ slug: {}, title: [], start: 7, speakers: 'no', before: 3 }] } },
    { site: { events: [{ ...GARDEN, recording: { youtubeId: {} }, end: [] }] } },
  ]
  for (const c of horrors) {
    const out = readSite(c)
    assert.ok(Array.isArray(out.events), `events was not an array for ${JSON.stringify(c)}`)
    assert.ok(Array.isArray(out.problems))
    assert.ok(out.site && typeof out.site === 'object')
  }
})

test('an undated event is dropped, and says so', () => {
  // The one drop that is about meaning rather than shape: there is nowhere to
  // put an event with no date, in a list whose whole order is the date.
  for (const bad of [undefined, '', 'November 30 2025', '2025-13-45', '30-11-2025']) {
    const out = one({ ...GARDEN, start: bad })
    assert.equal(out.events.length, 0, `${JSON.stringify(bad)} should not have produced an event`)
    assert.match(out.problems.join(' '), /start/)
  }
})

test('a two-day camp is not past on its second day', () => {
  // Told a participant standing in the room on the Sunday that it had already
  // finished, because past was computed from start rather than end.
  const camp = { slug: 'first-gathering', title: 'The first one', start: '2025-09-20', end: '2025-09-21', format: 'camp' }
  assert.equal(ok(camp, '2025-09-21').past, false, 'still running on the closing day')
  assert.equal(ok(camp, '2025-09-22').past, true)
  assert.equal(ok(camp, '2025-09-19').upcoming, true)
})

test('a one-day event is past the day after, not the day of', () => {
  assert.equal(ok(GARDEN, '2025-11-30').past, false)
  assert.equal(ok(GARDEN, '2025-12-01').past, true)
})

test('an end before the start is ignored, not obeyed', () => {
  const out = one({ ...GARDEN, end: '2025-11-01' })
  assert.equal(out.events[0].end, null)
  assert.equal(out.events[0].past !== undefined, true)
  assert.match(out.problems.join(' '), /before start/)
})

test('reserved slugs are refused rather than silently shadowed', () => {
  for (const slug of RESERVED) {
    const out = one({ ...GARDEN, slug })
    assert.equal(out.events.length, 0, `"${slug}" should have been refused`)
    assert.match(out.problems.join(' '), /platform itself/)
  }
})

test('a duplicate slug drops the second, keeping the first', () => {
  const out = readSite({ site: { events: [GARDEN, { ...GARDEN, title: 'Impostor' }] } })
  assert.equal(out.events.length, 1)
  assert.equal(out.events[0].title, 'What testing is actually for')
  assert.match(out.problems.join(' '), /appears twice/)
})

test('an unknown format is filed, never dropped', () => {
  // Losing a real gathering over a vocabulary disagreement would be worse than
  // filing it under 'other'.
  const out = one({ ...GARDEN, format: 'unconference' })
  assert.equal(out.events.length, 1)
  assert.equal(out.events[0].format, 'other')
  assert.match(out.problems.join(' '), /unconference/)
  for (const f of FORMATS) assert.equal(ok({ ...GARDEN, format: f }).format, f)
})

test('youtube ids survive every shape somebody will paste', () => {
  const id = 'qjURDNwwJP4'
  for (const v of [
    id,
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/live/${id}`,
    `https://www.youtube.com/watch?v=${id}&t=42s`,
  ]) assert.equal(youtubeId(v), id, `failed on ${v}`)

  // A wrong id renders a player that says "unavailable" on a page that looks
  // finished. Silent and late is exactly the failure worth catching early.
  for (const v of [null, '', 'not-an-id', 'abc', 12, {}]) assert.equal(youtubeId(v), null)
})

test('a bad recording does not take the event down with it', () => {
  const out = one({ ...GARDEN, recording: { youtubeId: 'nope' } })
  assert.equal(out.events.length, 1, 'the event survives')
  assert.equal(out.events[0].recording, null)
  assert.match(out.problems.join(' '), /recording/)
})

test('a speaker can be a bare string, because that is what people type', () => {
  assert.deepEqual(ok({ ...GARDEN, speakers: ['C. Speaker'] }).speakers,
    [{ name: 'C. Speaker', url: null, role: null, sameAs: [] }])
  // linkedin is accepted as an alias for url — it is what the field is in
  // practice on every page of the site this migrates.
  assert.equal(ok({ ...GARDEN, speakers: [{ name: 'K', linkedin: 'https://x' }] }).speakers[0].url, 'https://x')
  // A nameless speaker is dropped; the event is not.
  const out = one({ ...GARDEN, speakers: [{ role: 'Co-founder' }, 'Kali'] })
  assert.equal(out.events[0].speakers.length, 1)
})

test('before and after are separate halves, and after starts empty', () => {
  // The distinction is the point: an archive that cannot tell the invitation
  // from the residue cannot report the gap between them.
  const e = ok({ ...GARDEN, before: 'Are your teams burning out?', after: ['What we argued about.', 'What held up.'] })
  assert.deepEqual(e.before, ['Are your teams burning out?'])
  assert.equal(e.after.length, 2)
  assert.deepEqual(ok(GARDEN).after, [])
})

test('newest first, because that answers "is this still alive"', () => {
  const out = readSite({ site: { events: [
    { slug: 'a', title: 'A', start: '2023-04-13' },
    { slug: 'c', title: 'C', start: '2026-05-30' },
    { slug: 'b', title: 'B', start: '2025-11-30' },
  ] } })
  assert.deepEqual(out.events.map((e) => e.slug), ['c', 'b', 'a'])
})

test('coverage reports the gap it exists to make visible', () => {
  const out = readSite({ site: { events: [
    { slug: 'written', title: 'W', start: '2025-01-01', after: 'It happened.', recording: 'qjURDNwwJP4' },
    { slug: 'recorded', title: 'R', start: '2025-02-01', recording: 'bibEQqIlS5Y' },
    { slug: 'neither', title: 'N', start: '2025-03-01' },
    { slug: 'future', title: 'F', start: '2027-01-01' },
  ] } }, '2026-08-25')

  const c = coverage(out.events)
  assert.equal(c.past, 3, 'the future event is not part of the denominator')
  assert.equal(c.written, 1)
  assert.equal(c.recorded, 2)
  // The work queue: happened, nobody wrote it — newest first, because the
  // one you remember is the one you can still write.
  assert.deepEqual(c.unwritten.map((e) => e.slug), ['neither', 'recorded'])
  assert.equal(c.unwritten.find((e) => e.slug === 'recorded').recording, 'bibEQqIlS5Y')
})

test('nextUp is the soonest upcoming, not the newest', () => {
  const out = readSite({ site: { events: [
    { slug: 'far', title: 'Far', start: '2027-06-01' },
    { slug: 'soon', title: 'Soon', start: '2026-09-01' },
    { slug: 'gone', title: 'Gone', start: '2020-01-01' },
  ] } }, '2026-08-25')
  assert.equal(nextUp(out.events).slug, 'soon')
  assert.equal(nextUp(out.events.filter((e) => e.past)), null)
})

test('the index carries what a listing needs and no prose', () => {
  const out = readSite({ site: { events: [{ ...GARDEN, before: ['x'], after: ['y'] }] } })
  const [row] = indexOf(out.events)
  assert.equal(row.title, 'What testing is actually for')
  assert.equal(row.before, undefined, 'a listing must not ship every page')
  assert.equal(row.after, undefined)
})

test('the canonical url is stated once, without a trailing slash', () => {
  // Everything that names the site absolutely reads this: canonical tags, the
  // sitemap, structured data, links in mail. One place to be wrong, not nine.
  for (const u of ['https://example.org', 'https://example.org/', 'https://example.org///']) {
    assert.equal(readSite({ site: { url: u } }).site.url, 'https://example.org')
  }
})

// ── what it costs ────────────────────────────────────────────────────────────

test('FREE IS ZERO, AND ZERO IS NOT ABSENT', () => {
  // The whole reason price is a number and every read of it uses `!= null`.
  // A truthiness test drops 0, which is exactly the event most worth saying
  // the price of — and it drops it silently, into the state that means
  // "nobody told us".
  const free = one({ slug: 'a', title: 'A', start: '2027-01-01', price: 0 }).events[0]
  assert.equal(free.price, 0, 'free must survive as a stated price')

  const paid = one({ slug: 'b', title: 'B', start: '2027-01-01', price: 650 }).events[0]
  assert.equal(paid.price, 650)

  const unsaid = one({ slug: 'c', title: 'C', start: '2027-01-01' }).events[0]
  assert.equal(unsaid.price, null, 'no price recorded is not free')
})

test('a price that is not a number is reported rather than guessed at', () => {
  const out = one({ slug: 'a', title: 'A', start: '2027-01-01', price: 'six hundred' })
  assert.equal(out.events[0].price, null)
  assert.ok(out.problems.some((p) => /price/.test(p)), 'and it says so')
  // A negative price is not a discount, it is a typo.
  assert.equal(one({ slug: 'b', title: 'B', start: '2027-01-01', price: -5 }).events[0].price, null)
})

test('a currency is three letters or it is nothing', () => {
  assert.equal(readSite({ site: { currency: 'inr', events: [] } }).site.currency, 'INR')
  assert.equal(readSite({ site: { currency: 'rupees', events: [] } }).site.currency, null)
  assert.equal(readSite({ site: { events: [] } }).site.currency, null)
})

test('a poster is kept as written, path or URL', () => {
  assert.equal(one({ slug: 'a', title: 'A', start: '2027-01-01', poster: '/posters/a.png' })
    .events[0].poster, '/posters/a.png')
  assert.equal(one({ slug: 'b', title: 'B', start: '2027-01-01' }).events[0].poster, null)
})

test('an organiser is read like a speaker, and keeps their other profiles', () => {
  const { site } = readSite({
    site: {
      organisers: [
        { name: 'Ada', role: 'Convenor', url: 'https://ada.example', sameAs: ['https://www.linkedin.com/in/ada'] },
        'Grace',
        { role: 'Treasurer' },
      ],
      events: [],
    },
  })

  // Three in, two out: a person with no name is not a person.
  assert.equal(site.organisers.length, 2)
  assert.equal(site.organisers[0].name, 'Ada')
  assert.equal(site.organisers[0].role, 'Convenor')
  assert.equal(site.organisers[0].url, 'https://ada.example')
  assert.deepEqual(site.organisers[0].sameAs, ['https://www.linkedin.com/in/ada'])

  // A bare string is a name, the same shortcut a speaker gets, and it still
  // arrives with the full shape so nothing downstream has to test for it.
  assert.deepEqual(site.organisers[1], { name: 'Grace', url: null, role: null, sameAs: [] })
})

test('sameAs never invents entries, and survives being given nonsense', () => {
  const { site } = readSite({
    site: { organisers: [{ name: 'Ada' }, { name: 'Bo', sameAs: 'https://one.example' }, { name: 'Cy', sameAs: [null, '', 'https://ok.example'] }], events: [] },
  })
  // Absent is an empty list, not undefined: every caller can read .length.
  assert.deepEqual(site.organisers[0].sameAs, [])
  // A bare string is one profile, because that is what somebody types first.
  assert.deepEqual(site.organisers[1].sameAs, ['https://one.example'])
  // Blanks are dropped rather than emitted as empty strings, which would be a
  // claim that this person is also the page at "".
  assert.deepEqual(site.organisers[2].sameAs, ['https://ok.example'])
})
