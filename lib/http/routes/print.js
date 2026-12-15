// What gets printed. Admin only, and admin only for a reason: this endpoint
// returns every participant's name alongside a working badge signature, which
// together are enough to walk through check-in as somebody else.
import { get, json } from '../router.js'
import { principal, requireKind } from '../auth.js'
import { badges, tents, certificates, ROLES, NotSigned } from '../../print.js'
import { loadConfig } from '../../config.js'
import { pickEvent, getEvent } from '../../events.js'

// One route with a `kind`, because the router matches paths exactly and has
// stayed small by refusing to learn patterns. Same shape as /api/content.
const KINDS = {
  badges,
  tents,
  certificates,
  roles: async () => ROLES,
}

get('/api/print', async (req, url) => {
  const who = await principal(req)
  if (!requireKind(who, 'admin')) return json({ ok: false, error: 'unauthorized' }, 401)

  const kind = (url.searchParams.get('kind') || '').trim().toLowerCase()
  const build = KINDS[kind]
  if (!build) {
    return json({
      ok: false,
      error: 'unknown_kind',
      detail: `Ask for one of: ${Object.keys(KINDS).join(', ')}.`,
    }, 400)
  }

  try {
    // The event's own name, because a certificate that says "the event" is a
    // certificate nobody keeps: the one named by ?event=, or the only one that
    // prints anything. With no valid config there is no name to give, and
    // badges still print.
    const config = await loadConfig().catch(() => null)
    const picked = config ? pickEvent(config, url.searchParams.get('event'), 'print') : {}
    if (picked.error) return json({ ok: false, error: picked.error, events: picked.events }, 400)
    const event = picked.slug ? getEvent(config, picked.slug).title : null
    return json({ ok: true, kind, event, items: await build({ eventSlug: picked.slug }) })
  } catch (e) {
    // The one failure worth its own status. A print run started without a
    // signing key produces cardstock that fails at the door, so it stops here
    // and says why rather than returning a list that looks fine.
    if (e instanceof NotSigned) {
      return json({ ok: false, error: 'not_signed', detail: e.message }, 409)
    }
    throw e
  }
})
