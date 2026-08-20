// Public reading matter. No credential: these are the pages on the poster.
import { get, json } from '../router.js'
import { loadConfig } from '../../config.js'
import { readContent, indexOf } from '../../content.js'

const load = async () => {
  try {
    return readContent(await loadConfig())
  } catch {
    // A config that will not load is already fatal everywhere it matters. This
    // route answering "no pages" rather than 500ing means a broken config
    // costs an adopter the FAQ, not the whole site.
    return { pages: [], problems: [] }
  }
}

/**
 * One route, because the router matches paths EXACTLY and has stayed small by
 * refusing to learn patterns. `/api/content/:slug` would simply never match,
 * and teaching it to would trade a documented design decision for a nicer URL
 * on an endpoint no human reads.
 *
 * Without `?slug=` it returns an INDEX rather than the pages. Content is prose
 * and there can be a lot of it; a menu needs two fields per page. This runs on
 * venue wifi holding up four hundred phones, where shipping the whole code of
 * conduct to draw a nav bar is invisible on a laptop and painful in the hall.
 */
get('/api/content', async (_req, url) => {
  const { pages, problems } = await load()
  const slug = (url.searchParams.get('slug') || '').trim().toLowerCase()

  if (slug) {
    const page = pages.find((p) => p.slug === slug)
    if (!page) return json({ ok: false, error: 'not_found' }, 404)
    return json({ ok: true, page })
  }

  return json({
    ok: true,
    pages: indexOf(pages),
    // Surfaced rather than swallowed. A page dropped for a typo otherwise just
    // fails to exist, and whoever wrote it has nowhere to look. Only the shape
    // is reported, never the content.
    problems,
  })
})
