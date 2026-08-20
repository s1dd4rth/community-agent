// The pages a participant reads: agenda, questions, the code of conduct.
//
// WHY THIS IS NOT VALIDATED LIKE THE REST OF THE CONFIG. Everything in
// config.js fails at STARTUP on purpose, because a wrong scan kind or a missing
// rubric dimension surfaces at 3 AM as a refused badge or a blank email subject,
// and the only safe moment to find that is before anyone is standing in a queue.
//
// Prose is not that. A code of conduct with a missing heading is a page that
// looks odd. If it were validated the same way, editing the FAQ on the morning
// of the event could stop the server booting and take check-in down with it —
// trading a typo for an outage, in the direction nobody wants.
//
// So content is checked leniently and NEVER throws. A malformed page is dropped
// and reported through problems(), the rest of the site carries on, and the
// operational half is untouched by anything written here.
//
// THREE SHAPES, NOT NINE PAGES. The site this was extracted from had nine
// hand-written data files — agenda, FAQ, conduct, timeline, team rules, past
// events, workshop, tracks, recognition. Read together they are three shapes
// wearing different names: a list of questions, a list of titled sections, and
// a set of times with things happening at them. Building nine page components
// would have meant an adopter with a tenth kind of page writing React. Three
// kinds and a slug means they write config.

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const arr = (v) => (Array.isArray(v) ? v : [])

/** Paragraphs. A single string is one paragraph; nobody should have to wrap it. */
const paras = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [str(v)].filter(Boolean))

export const KINDS = ['qa', 'sections', 'schedule']

// A page claiming one of these would shadow the running of the event. React
// Router ranks a static path above a dynamic one, so /scan would still win —
// but an organiser whose page silently never appears has no way to find out
// why, and "it is taken" costs one line to say.
export const RESERVED = [
  'api', 'assets', 'scan', 'ops', 'feedback', 'team', 'register', 'judge', 'demo',
]

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const problems = []

function page(raw, index) {
  const at = `content.pages[${index}]`
  const slug = str(raw?.slug)?.toLowerCase()
  const title = str(raw?.title)

  if (!slug || !SLUG.test(slug)) {
    problems.push(`${at}.slug: expected lowercase words joined by hyphens, got ${JSON.stringify(raw?.slug)} — page dropped`)
    return null
  }
  if (RESERVED.includes(slug)) {
    problems.push(`${at}.slug: "${slug}" is used by the platform itself — page dropped. Pick another word.`)
    return null
  }
  if (!title) {
    problems.push(`${at}.title: every page needs a heading — page "${slug}" dropped`)
    return null
  }
  if (!KINDS.includes(raw?.kind)) {
    problems.push(`${at}.kind: expected one of ${KINDS.join(', ')}, got ${JSON.stringify(raw?.kind)} — page "${slug}" dropped`)
    return null
  }

  const base = { slug, title, kind: raw.kind, intro: paras(raw.intro) }
  const items = arr(raw.items)

  if (raw.kind === 'qa') {
    base.items = items
      .map((i) => ({ q: str(i?.q), a: paras(i?.a) }))
      .filter((i) => i.q && i.a.length)
  } else if (raw.kind === 'sections') {
    base.items = items
      .map((i) => ({ title: str(i?.title), body: paras(i?.body) }))
      .filter((i) => i.title || i.body.length)
  } else {
    // schedule: groups of slots. A day, or a phase of the run-up — the same
    // shape either way, which is why the agenda and the pre-event timeline
    // stopped being two different files.
    base.items = items
      .map((g) => ({
        label: str(g?.label),
        note: str(g?.note),
        slots: arr(g?.slots)
          .map((s) => ({
            at: str(s?.at),
            title: str(s?.title),
            detail: str(s?.detail),
            // 'key' is a moment people plan around; 'meal' is a break. Anything
            // else is ordinary and gets no emphasis, because a page where
            // everything is highlighted has highlighted nothing.
            kind: ['key', 'meal'].includes(s?.kind) ? s.kind : null,
          }))
          .filter((s) => s.title),
      }))
      .filter((g) => g.slots.length || g.label)
  }

  if (!base.items.length && !base.intro.length) {
    problems.push(`${at}: page "${slug}" has no readable content — dropped`)
    return null
  }
  return base
}

/**
 * The pages, from a whole config object. Never throws.
 *
 * @returns {{pages: object[], problems: string[]}}
 */
export function readContent(config) {
  problems.length = 0
  const raw = arr(config?.content?.pages)
  const seen = new Set()
  const pages = []

  for (const [i, p] of raw.entries()) {
    const built = page(p, i)
    if (!built) continue
    if (seen.has(built.slug)) {
      problems.push(`content.pages[${i}].slug: "${built.slug}" appears twice — the second was dropped`)
      continue
    }
    seen.add(built.slug)
    pages.push(built)
  }
  return { pages, problems: [...problems] }
}

/** Slug and heading only. What a menu needs, without shipping every page to build one. */
export const indexOf = (pages) => pages.map(({ slug, title }) => ({ slug, title }))
