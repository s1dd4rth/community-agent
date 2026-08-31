import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { _setDbForTests } from '../lib/db.js'
import { ensureSchema } from '../lib/schema.js'
import { record, existing, countsByEvent } from '../lib/registrations.js'

// A REAL POSTGRES, not a fake. The bug these tests pin down — NULLs being
// distinct in a unique index, so `on conflict (external_id)` never fires for a
// public form — is a property of the engine, and an injected stub that returns
// whatever it is told would have agreed the code was fine. PGlite is Postgres
// compiled to WASM, so the constraint behaviour under test is the real one.
let pg
before(async () => {
  pg = new PGlite()
  _setDbForTests(async (strings, ...vals) => {
    const text = strings.reduce((a, s, i) => a + s + (i < vals.length ? `$${i + 1}` : ''), '')
    if (!vals.length) { const rs = await pg.exec(text); return rs[rs.length - 1]?.rows ?? [] }
    return (await pg.query(text, vals)).rows
  })
  await ensureSchema()
})

const rows = async (q) => (await pg.query(q)).rows

test('a registration belongs to an event', async () => {
  await record({ email: 'a@example.org', name: 'A', eventSlug: 'driving-digital' })
  const [r] = await rows("select event_slug from registrations where email='a@example.org'")
  assert.equal(r.event_slug, 'driving-digital')
})

test("no event means '', never NULL", async () => {
  // The whole reason the column is not nullable. A NULL here would repeat the
  // bug it sits next to: it compares equal to nothing, including itself, so
  // every count and every conflict clause quietly stops working.
  await record({ email: 'b@example.org', name: 'B' })
  const [r] = await rows("select event_slug from registrations where email='b@example.org'")
  assert.equal(r.event_slug, '')
  const [{ n }] = await rows('select count(*)::int as n from registrations where event_slug is null')
  assert.equal(n, 0)
})

test('the same person can register for two different events', async () => {
  await record({ email: 'c@example.org', name: 'C', eventSlug: 'first-gathering' })
  await record({ email: 'c@example.org', name: 'C', eventSlug: 'what-testing-is-for' })
  const [{ n }] = await rows("select count(*)::int as n from registrations where email='c@example.org'")
  assert.equal(n, 2, 'two gatherings, two registrations — not a duplicate')
})

test('existing() finds a prior registration for the same event only', async () => {
  await record({ email: 'd@example.org', name: 'D', eventSlug: 'the-agent-jam' })
  assert.ok(await existing({ email: 'd@example.org', eventSlug: 'the-agent-jam' }))
  assert.equal(await existing({ email: 'd@example.org', eventSlug: 'first-gathering' }), null)
  // An address is not case sensitive. The same person typing their own name
  // with a capital on Tuesday is the same person.
  assert.ok(await existing({ email: 'D@EXAMPLE.ORG', eventSlug: 'the-agent-jam' }))
})

test('record() still does NOT dedupe, and says so', async () => {
  // Pinning the real behaviour rather than the behaviour a comment claimed.
  // The log is append-only on purpose; the double-click guard lives at the
  // route. If this ever starts passing at 1, the log has started rewriting
  // history and something upstream changed its mind without saying so.
  await record({ email: 'e@example.org', name: 'E', eventSlug: 'x' })
  await record({ email: 'e@example.org', name: 'E', eventSlug: 'x' })
  const [{ n }] = await rows("select count(*)::int as n from registrations where email='e@example.org'")
  assert.equal(n, 2)
})

test('an external id still dedupes, which is what that clause is for', async () => {
  await record({ email: 'f@example.org', name: 'F', externalId: 'FORM-1' })
  const second = await record({ email: 'f@example.org', name: 'F', externalId: 'FORM-1' })
  assert.equal(second, null, 'null means we already had this external id')
  const [{ n }] = await rows("select count(*)::int as n from registrations where email='f@example.org'")
  assert.equal(n, 1)
})

test('counts are per event, and separate rows from people', async () => {
  // Denominators are the thing you will get wrong. "How many registered" and
  // "how many people registered" are different numbers the moment anybody
  // submits twice, and quoting one while meaning the other is how a room is
  // booked for the wrong number.
  const counts = await countsByEvent()
  const x = counts.find((c) => c.event_slug === 'x')
  assert.equal(x.registrations, 2, 'two submissions')
  assert.equal(x.people, 1, 'one person')
})
