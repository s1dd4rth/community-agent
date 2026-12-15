// Public: which events exist and what each switches on.
//
// The app reads this to decide which screens to offer and, where a screen
// serves several events, which to ask about. Nothing here is more than the
// public archive already says — a slug, a type, a title — plus the switches,
// which are what an unknown route's 404 would reveal one at a time anyway.
import { get, json } from '../router.js'
import { readConfigModule } from '../../config.js'
import { listEvents } from '../../events.js'

get('/api/features', async () => {
  let events = []
  try {
    events = listEvents(await readConfigModule())
  } catch {
    // No config, or a broken one: nothing is switched on, the same answer the
    // router's gate gives.
  }
  return json({
    ok: true,
    events: events.map((e) => ({ slug: e.slug, type: e.type, title: e.title, modules: e.modules })),
  })
})
