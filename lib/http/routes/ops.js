import { get, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { snapshot, wronglyClosed, presence } from '../../ops.js'
import { silent } from '../../stations.js'

get('/api/ops', async (req) => {
  const who = await principal(req)
  if (!requireKind(who, 'admin')) return json({ ok: false, error: 'unauthorized' }, 401)
  const [snap, quiet, wrong] = await Promise.all([snapshot(), silent(), wronglyClosed()])
  return json({
    ok: true,
    ...snap,
    silentStations: quiet.map((s) => s.name),
    // Surfaced at the top level rather than buried: it is the only evidence a
    // closure was wrong, and it needs to be seen without being looked for.
    refusedAfterClosing: wrong,
    presence: await presence().then((p) => ({ inside: p.inside, outside: p.outside })),
  })
})
