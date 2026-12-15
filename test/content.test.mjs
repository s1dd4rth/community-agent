import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readContent, RESERVED } from '../lib/content.js'

process.env.COMMUNITY_CONFIG = 'community.config.example.js'
const { handle } = await import('../lib/http/app.js')
const GET = (p) => handle(new Request(`https://example.org${p}`))

const one = (page) => readContent({ content: { pages: [page] } })

test('content never throws, whatever is in it', () => {
  // THE WHOLE REASON THIS IS NOT VALIDATED LIKE THE REST OF THE CONFIG.
  // config.js fails at startup on purpose — a wrong scan kind surfaces at 3 AM
  // as a refused badge. Prose is not that, and if a missing FAQ heading could
  // stop the server booting, then editing the FAQ on the morning of the event
  // takes check-in down with it.
  const horrors = [
    undefined, null, 'a string', 42, [],
    { content: null },
    { content: { pages: 'not an array' } },
    { content: { pages: [null, undefined, 0, 'x', []] } },
    { content: { pages: [{ slug: {}, title: [], kind: 7, items: 'no' }] } },
  ]
  for (const c of horrors) {
    const out = readContent(c)
    assert.ok(Array.isArray(out.pages), `pages was not an array for ${JSON.stringify(c)}`)
    assert.ok(Array.isArray(out.problems))
  }
})

test('a broken page is dropped and the rest of the site survives it', () => {
  const { pages, problems } = readContent({
    content: {
      pages: [
        { slug: 'good', title: 'Fine', kind: 'qa', items: [{ q: 'Q?', a: 'A.' }] },
        { slug: 'bad', title: 'Missing kind', items: [] },
        { slug: 'also-good', title: 'Also fine', kind: 'sections', items: [{ title: 'T', body: 'B' }] },
      ],
    },
  })
  assert.deepEqual(pages.map((p) => p.slug), ['good', 'also-good'])
  assert.equal(problems.length, 1)
  assert.match(problems[0], /kind/)
})

test('a page cannot claim a path the event runs on', () => {
  // React Router ranks a static segment above a dynamic one, so /scan would
  // win regardless. But an organiser whose page silently never appears has
  // nowhere to look, and saying "that word is taken" costs one line.
  for (const slug of RESERVED) {
    const { pages, problems } = one({ slug, title: 'Hijack', kind: 'qa', items: [{ q: 'Q?', a: 'A.' }] })
    assert.equal(pages.length, 0, `${slug} was allowed`)
    assert.match(problems[0], /used by the platform/)
  }
})

test('the same slug twice keeps the first', () => {
  const { pages, problems } = readContent({
    content: {
      pages: [
        { slug: 'faq', title: 'First', kind: 'qa', items: [{ q: 'A?', a: '1' }] },
        { slug: 'faq', title: 'Second', kind: 'qa', items: [{ q: 'B?', a: '2' }] },
      ],
    },
  })
  assert.equal(pages.length, 1)
  assert.equal(pages[0].title, 'First')
  assert.match(problems[0], /twice/)
})

test('a string and a list of strings both mean paragraphs', () => {
  // Nobody should have to wrap one sentence in an array to satisfy a schema.
  const { pages } = one({
    slug: 'x', title: 'X', kind: 'qa',
    items: [{ q: 'One?', a: 'Just one.' }, { q: 'Two?', a: ['First.', 'Second.'] }],
  })
  assert.deepEqual(pages[0].items[0].a, ['Just one.'])
  assert.deepEqual(pages[0].items[1].a, ['First.', 'Second.'])
})

test('empty and whitespace entries are dropped, not rendered as gaps', () => {
  const { pages } = one({
    slug: 'x', title: 'X', kind: 'sections',
    items: [{ title: 'Real', body: ['Text.', '   ', ''] }, { title: '  ', body: [] }],
  })
  assert.equal(pages[0].items.length, 1)
  assert.deepEqual(pages[0].items[0].body, ['Text.'])
})

test('a schedule keeps only slots that say what is happening', () => {
  const { pages } = one({
    slug: 'when', title: 'When', kind: 'schedule',
    items: [{
      label: 'Saturday',
      slots: [
        { at: '09:00', title: 'Doors' },
        { at: '10:00' },                                  // nothing happening
        { at: '13:00', title: 'Lunch', kind: 'meal' },
        { at: '14:00', title: 'Thing', kind: 'invented' },  // unknown emphasis
      ],
    }],
  })
  const slots = pages[0].items[0].slots
  assert.deepEqual(slots.map((s) => s.title), ['Doors', 'Lunch', 'Thing'])
  assert.equal(slots[1].kind, 'meal')
  assert.equal(slots[2].kind, null, 'an unknown kind becomes no emphasis rather than being trusted')
})

test('the example config ships pages that actually work', async () => {
  // The example is what an adopter copies. A broken one is a bad first hour.
  const r = await GET('/api/content')
  assert.equal(r.status, 200)
  const d = await r.json()
  assert.deepEqual(d.problems, [], 'the shipped example has content problems')
  assert.ok(d.pages.length >= 3)
  for (const p of d.pages) {
    assert.ok(p.slug && p.title)
    assert.deepEqual(Object.keys(p).sort(), ['slug', 'title'],
      'the index leaks page bodies — it exists so a nav bar does not download the whole conduct')
  }
})

test('one page comes back whole, and a missing one 404s', async () => {
  const d = await (await GET('/api/content?slug=faq')).json()
  assert.equal(d.page.kind, 'qa')
  assert.ok(d.page.items.length)

  const missing = await GET('/api/content?slug=nothing-here')
  assert.equal(missing.status, 404)
})

test('a content path never shadows the running of the event', async () => {
  // The API half of the claim the router makes on the client. /api/content
  // answers JSON; the operational endpoints keep answering as themselves.
  for (const p of ['/api/ops', '/api/scan/roster']) {
    const r = await GET(p)
    assert.equal(r.status, 401, `${p} stopped being itself`)
  }
})

test('a static route always beats the content wildcard, whatever the order', async () => {
  // The claim the client side rests on. `/:slug` sits next to /scan, /ops and
  // /team in the router, and if a dynamic segment ever outranked a static one
  // then every operational screen would silently become a content page that
  // does not exist. React Router documents static-wins, and this pins it —
  // "true until a version bump" is exactly the kind of assumption worth a test.
  //
  // The paths are READ OUT OF App.jsx rather than retyped here. A hand-copied
  // list tests the list, not the application, and drifts the first time
  // somebody adds a route.
  const { matchRoutes } = await import('react-router-dom')
  const { readFileSync } = await import('node:fs')

  const src = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8')
  const paths = [...src.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1])
  assert.ok(paths.includes('/:slug'), 'the content route is not in App.jsx any more')
  // The screens are mapped from lib/screens.js rather than written out, so
  // they are read from there — the same list App.jsx renders.
  const { SCREENS } = await import('../lib/screens.js')
  assert.match(src, /screensFor\(/, 'App.jsx no longer builds its screens from lib/screens.js')
  paths.push(...Object.keys(SCREENS))

  const routes = paths.map((path) => ({ path }))
  const fixed = paths.filter((p) => p !== '/:slug' && p !== '*' && p !== '/')

  for (const p of fixed) {
    const hit = matchRoutes(routes, p)?.at(-1)?.route?.path
    assert.equal(hit, p, `${p} was captured by the content route`)
  }
  assert.equal(matchRoutes(routes, '/agenda')?.at(-1)?.route?.path, '/:slug')
})

test('prose stays prose: config text is never treated as markup', async () => {
  // An event site renders text an organiser pasted into a config file, often in
  // a hurry, sometimes copied from a document. If that were injected as HTML,
  // a stray angle bracket would break the page and a malicious one would turn
  // the event site into a phishing page carrying the event's own domain.
  //
  // React escapes by default, so the guard is simply never opting out. That is
  // a property of the source, so it is checked in the source — the alternative
  // is a DOM library nobody needs for one assertion.
  const { readFileSync } = await import('node:fs')
  const { withoutComments } = await import('./source-utils.mjs')
  // Comments stripped first. The comment in that file EXPLAINS that it never
  // injects HTML, and the first version of this test matched the explanation.
  const src = withoutComments(readFileSync(new URL('../src/pages/Content.jsx', import.meta.url), 'utf8'))
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/,
    'the content renderer injects HTML from a config file')

  // And the pipeline hands the text through unchanged rather than half-cleaning
  // it — a sanitiser that strips some characters and not others is worse than
  // none, because it looks like protection.
  const nasty = '<script>alert(1)</script> & "quoted" <b>bold</b>'
  const { pages } = readContent({
    content: { pages: [{ slug: 'x', title: 'X', kind: 'qa', items: [{ q: 'Q?', a: nasty }] }] },
  })
  assert.equal(pages[0].items[0].a[0], nasty)
})
