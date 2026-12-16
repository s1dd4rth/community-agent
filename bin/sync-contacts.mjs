#!/usr/bin/env node
// Keep Resend's audience and this database in step.
//
// DRY RUN BY DEFAULT. Pass --write to apply.
//
// TWO DIRECTIONS, AND THEY ARE NOT SYMMETRICAL.
//
//   out  everybody who has ever registered becomes a contact, so there is
//        somewhere for a broadcast to be sent from and somewhere for an
//        unsubscribe link to point.
//
//   in   anybody Resend says has unsubscribed is written into mail_optouts,
//        so that a one-off sent from a script here honours a decision made in
//        a broadcast over there. This is the direction that matters. Without
//        it, opting out of a newsletter would still leave somebody receiving
//        everything else this platform sends.
//
// The event each person attended is NOT pushed. That lives in `registrations`,
// keyed and queryable, and a Resend contact has nowhere to put it. Segmenting a
// send by event is a SQL query here, not a folder there.
import { loadEnv } from '../lib/env.js'
loadEnv()

import { db, openDb, closeDb } from '../lib/db.js'
import { ensureAudience, listContacts, addContact, splitName, listAudiences, pushable } from '../lib/mail/contacts.js'
import { optOut, countOptOuts, optedOut } from '../lib/optouts.js'
import { loadSiteConfig } from '../lib/config.js'

const WRITE = process.argv.includes('--write')
// Named after the community, read from the config rather than written here.
// It was hardcoded in two scripts, which is its own argument for deriving it
// once: two copies of a constant are two chances to disagree.
// loadSiteConfig RESOLVES WITH NULL when there is no config; it does not
// reject. So the .catch() that used to be here never ran, and destructuring
// straight off it threw before the script printed a single line. Optional
// chaining is the guard that actually matches the contract.
const cfg = await loadSiteConfig().catch(() => null)
const named = process.argv.includes('--audience')
  ? process.argv[process.argv.indexOf('--audience') + 1]
  : cfg?.site?.name
// SAY SO RATHER THAN QUIETLY PICKING ONE. Falling back to a generic name is not
// a harmless default here: with --write it creates a SECOND audience and splits
// the list, so half the community is somewhere the next broadcast will not look.
// The failure is invisible in the output unless the output names it.
if (!named) {
  console.error('No community name: site.name is not in the config and --audience was not given.')
  console.error('Set COMMUNITY_CONFIG to your config file, or pass --audience "Your Community".')
  console.error('Refusing to guess, because guessing here splits the list in two.')
  process.exit(1)
}
const AUDIENCE = named

const ctx = { apiKey: process.env.RESEND_API_KEY }
if (!ctx.apiKey) {
  console.error('RESEND_API_KEY is not set. It is marked sensitive in Vercel, so it')
  console.error('cannot be pulled — put it in .env.local by hand to run this.')
  process.exit(1)
}

await openDb()
const sql = db()

// What the account actually allows, asked rather than assumed. Audience limits
// differ by plan and the answer decides whether any of this works.
let audiences
try {
  audiences = await listAudiences(ctx)
  console.log(`account has ${audiences.length} audience(s): ${audiences.map((a) => a.name).join(', ') || '(none)'}`)
} catch (e) {
  console.error(`\nCould not list audiences: ${e.message}`)
  console.error('If this says audiences are unavailable on the plan, then contacts')
  console.error('and broadcasts are not usable and sending stays one message at a time.')
  process.exit(1)
}

const people = await sql`
  select lower(email) as email, max(name) as name, count(distinct event_slug)::int as events
  from registrations where email <> '' group by 1 order by 1`
console.log(`${people.length} distinct people in the database`)

// Read BEFORE either path branches, so the dry run and the real run answer the
// same question. A dry run that reports a different number from the one --write
// then acts on is worse than no dry run: it is the number somebody approves.
//
// optedOut() throws rather than returning an empty set when the table cannot be
// read, and that is load-bearing here. An empty set would read as "nobody has
// opted out" and push every one of them.
const blocked = await optedOut()
console.log(`${blocked.size} of them have opted out and will not be pushed`)

if (!WRITE) {
  const existing = audiences.find((a) => a.name === AUDIENCE)
  console.log(`\nWOULD ensure audience "${AUDIENCE}" ${existing ? `(exists, id ${existing.id})` : '(would be created)'}`)
  if (existing) {
    const contacts = await listContacts(existing.id, ctx)
    const known = new Set(contacts.map((c) => c.email))
    const { add, suppressed } = pushable(people, { known, blocked })
    // Counted against what Resend already says, not against everybody who has
    // ever unsubscribed: the ones already sitting in the audience are not about
    // to be pushed anywhere, so naming them here would inflate the number that
    // matters — how many this run would have wrongly resubscribed.
    const unsub = contacts.filter((c) => c.unsubscribed)
    console.log(`WOULD add ${add.length} contact(s) of ${people.length}; `
      + `${people.length - add.length - suppressed.length} already there, `
      + `${suppressed.length} held back as opted out`)
    console.log(`WOULD record ${unsub.length} unsubscribe(s) locally`)
  } else {
    const { add, suppressed } = pushable(people, { known: new Set(), blocked })
    console.log(`WOULD add ${add.length} contact(s) of ${people.length}, `
      + `${suppressed.length} held back as opted out`)
  }
  console.log('\nDry run. Nothing was written, here or at Resend. Pass --write to apply.')
  process.exit(0)
}

const audience = await ensureAudience(AUDIENCE, ctx)
console.log(`audience "${audience.name}" ${audience.created ? 'created' : 'found'} — ${audience.id}`)

const contacts = await listContacts(audience.id, ctx)
const known = new Set(contacts.map((c) => c.email))

// ── out: people this database knows, that Resend does not ────────────────────
// Minus anybody who has opted out. See pushable(): they are absent from the
// audience precisely BECAUSE they left, so "not known there" is the one test
// that must not be read as "safe to add".
const { add: toAdd, suppressed } = pushable(people, { known, blocked })
let added = 0
const failed = []
for (const p of toAdd) {
  const { firstName, lastName } = splitName(p.name)
  try {
    const r = await addContact(audience.id, { email: p.email, firstName, lastName }, ctx)
    // An id the provider returned, or it did not happen.
    if (r.id) added += 1
    else failed.push({ email: p.email, why: 'no id returned' })
  } catch (e) {
    failed.push({ email: p.email, why: e.message })
  }
}

// ── in: decisions made at Resend, brought back here ──────────────────────────
//
// NEW opt-outs are counted apart from ones already on file. optOut is
// idempotent, so counting every unsubscribed contact printed "recorded 37" on
// a second run that changed nothing — a true number describing an event that
// did not happen, which is the shape of report this codebase exists to refuse.
//
// And each one is attempted separately. A bare await here meant the first
// failure threw out of the script, past the summary, so a run that had already
// added ninety contacts reported none of them: the work was done and the
// record of it was lost on the way to the screen.
let recorded = 0
let alreadyKnown = 0
const optOutFailed = []
for (const c of contacts) {
  if (!c.unsubscribed) continue
  try {
    const { created } = await optOut(c.email, { source: 'resend', note: `audience ${audience.name}` })
    if (created) recorded += 1
    else alreadyKnown += 1
  } catch (e) {
    optOutFailed.push({ email: c.email, why: e.message })
  }
}

console.log(`\nadded ${added} contact(s) to Resend of ${toAdd.length} attempted`)
console.log(`held back ${suppressed.length} who have opted out`)
console.log(`recorded ${recorded} NEW unsubscribe(s) locally; ${alreadyKnown} already on file`
  + ` — ${await countOptOuts()} people opted out in total`)
if (failed.length) {
  console.log(`\nFAILED to add ${failed.length}:`)
  for (const f of failed) console.log(`   ${f.email} — ${f.why}`)
}
// Louder than the add failures, because this is the direction that protects
// somebody: an unsubscribe we did not manage to write down is one this platform
// will keep writing to until the next successful run.
if (optOutFailed.length) {
  console.log(`\nFAILED to record ${optOutFailed.length} unsubscribe(s) — these people are NOT yet suppressed here:`)
  for (const f of optOutFailed) console.log(`   ${f.email} — ${f.why}`)
  process.exitCode = 1
}
await closeDb()
