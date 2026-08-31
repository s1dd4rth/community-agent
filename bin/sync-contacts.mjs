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

import { db } from '../lib/db.js'
import { ensureAudience, listContacts, addContact, splitName, listAudiences } from '../lib/mail/contacts.js'
import { optOut, countOptOuts } from '../lib/optouts.js'
import { loadSiteConfig } from '../lib/config.js'

const WRITE = process.argv.includes('--write')
// Named after the community, read from the config rather than written here.
// It was hardcoded in two scripts, which is its own argument for deriving it
// once: two copies of a constant are two chances to disagree.
const { site: siteBlock } = await loadSiteConfig().catch(() => ({ site: {} }))
const AUDIENCE = process.argv.includes('--audience')
  ? process.argv[process.argv.indexOf('--audience') + 1]
  : (siteBlock?.name || 'Community')

const ctx = { apiKey: process.env.RESEND_API_KEY }
if (!ctx.apiKey) {
  console.error('RESEND_API_KEY is not set. It is marked sensitive in Vercel, so it')
  console.error('cannot be pulled — put it in .env.local by hand to run this.')
  process.exit(1)
}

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

if (!WRITE) {
  const existing = audiences.find((a) => a.name === AUDIENCE)
  console.log(`\nWOULD ensure audience "${AUDIENCE}" ${existing ? `(exists, id ${existing.id})` : '(would be created)'}`)
  if (existing) {
    const contacts = await listContacts(existing.id, ctx)
    const known = new Set(contacts.map((c) => c.email))
    const toAdd = people.filter((p) => !known.has(p.email))
    const unsub = contacts.filter((c) => c.unsubscribed)
    console.log(`WOULD add ${toAdd.length} contact(s); ${people.length - toAdd.length} already there`)
    console.log(`WOULD record ${unsub.length} unsubscribe(s) locally`)
  } else {
    console.log(`WOULD add ${people.length} contact(s)`)
  }
  console.log('\nDry run. Nothing was written, here or at Resend. Pass --write to apply.')
  process.exit(0)
}

const audience = await ensureAudience(AUDIENCE, ctx)
console.log(`audience "${audience.name}" ${audience.created ? 'created' : 'found'} — ${audience.id}`)

const contacts = await listContacts(audience.id, ctx)
const known = new Set(contacts.map((c) => c.email))

// ── out: people this database knows, that Resend does not ────────────────────
let added = 0
const failed = []
for (const p of people) {
  if (known.has(p.email)) continue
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
let recorded = 0
for (const c of contacts) {
  if (!c.unsubscribed) continue
  await optOut(c.email, { source: 'resend', note: `audience ${audience.name}` })
  recorded += 1
}

console.log(`\nadded ${added} contact(s) to Resend`)
console.log(`recorded ${recorded} unsubscribe(s) locally — ${await countOptOuts()} people opted out in total`)
if (failed.length) {
  console.log(`\nFAILED ${failed.length}:`)
  for (const f of failed) console.log(`   ${f.email} — ${f.why}`)
}
