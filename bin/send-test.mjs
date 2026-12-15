// The Phase 1 acceptance test: a fresh install sends one templated email to one
// person, from a config file.
//
//   node bin/send-test.mjs you@example.com            (dry run — lists it)
//   node bin/send-test.mjs you@example.com --send
//
// Defaults to a dry run because every send path in this platform does. The flag
// is the point: it is the difference between "I think this is right" and "this
// is going to four hundred people".
import { loadEnv } from '../lib/env.js'
loadEnv()

import { loadConfig } from '../lib/config.js'
import { listEvents, forEvent } from '../lib/events.js'
import { compose } from '../lib/mail/render.js'
import { send } from '../lib/mail/index.js'
import { ensureMailModel } from '../lib/mail/sends.js'
import { openDb, closeDb } from '../lib/db.js'

const to = process.argv[2]
const doSend = process.argv.includes('--send')
const eventArg = process.argv.indexOf('--event')
const eventSlug = eventArg > 0 ? process.argv[eventArg + 1] : null
const once = process.argv.includes('--once')
if (!to || to.startsWith('--')) {
  console.log('usage: node bin/send-test.mjs <email> [--event <slug>] [--send] [--once]')
  process.exit(1)
}

const config = await loadConfig()
const events = listEvents(config)
if (!events.length) {
  console.log('config OK, but it lists no events yet — add one to `events` first.')
  process.exit(1)
}
// The event named, or the first hackathon (the welcome is a team email), or
// the first event of any kind.
const view = forEvent(config, eventSlug || (events.find((e) => e.modules.teams) || events[0]).slug)
console.log(`config OK — ${events.length} event(s); using ${view.event.title}, `
            + `${view.tracks?.length ?? 0} tracks, ${view.rubric?.dimensions.length ?? 0} rubric dimensions, `
            + `mail via ${process.env.MAIL_PROVIDER || config.mail.provider}`)

const message = compose('welcome', {
  event: { ...view.event, url: `${String(config.site.url).replace(/\/+$/, '')}/events/${view.event.slug}` },
  team: { name: 'Test Team', code: 'TEAM-001' },
})

// --once exercises the idempotency ledger, which needs a database. Without it
// the test runs with no database at all, which is what a first install has.
if (once) {
  await openDb()
  await ensureMailModel()
}

const res = await send({ to, ...message }, {
  dryRun: !doSend,
  ...(once ? { once: { kind: 'test', key: to } } : {}),
})

console.log('\nresult:', JSON.stringify(res, null, 2))
if (!doSend) console.log('\nDry run. Add --send to actually send it.')
await closeDb()
