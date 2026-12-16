import { get, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { snapshot, wronglyClosed, presence } from '../../ops.js'
import { silent } from '../../stations.js'
import { eventFrom } from '../event.js'

get('/api/ops', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'admin')) return json({ ok: false, error: 'unauthorized' }, 401)
  const e = await eventFrom(url, null, 'scanKinds')
  if (e.response) return e.response
  const eventSlug = e.slug
  const [snap, quiet, wrong] = await Promise.all([snapshot({ eventSlug }), silent({ eventSlug }), wronglyClosed({ eventSlug })])
  return json({
    ok: true,
    ...snap,
    silentStations: quiet.map((s) => s.name),
    // Surfaced at the top level rather than buried: it is the only evidence a
    // closure was wrong, and it needs to be seen without being looked for.
    refusedAfterClosing: wrong,
    presence: await presence({ eventSlug }).then((p) => ({ inside: p.inside, outside: p.outside })),
  })
}, { feature: 'scanKinds' })
