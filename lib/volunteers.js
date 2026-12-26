// Volunteers on file: who runs the day, so they can be emailed with `send` and,
// when they have a hall, given the crew link for it.
//
// A volunteer is (event_slug, lower(email)): one inbox, one row, however many
// times a list names them. Rows come from a CSV (`name, email, role, hall`) and
// carry `source` and `status` like speakers do. NEVER DELETES: a re-import only
// adds and updates, and a person who is no longer on the list stays on file.
//
// A row with a `hall` gets a crew link on commit, minted by lib/crew.js
// createLink (the one place links are made). A volunteer who already has a live
// link for that hall keeps it. THIS NEVER REVOKES A LINK, and never re-issues
// one an organiser revoked (that was deliberate; it is reported instead). A
// volunteer moved to another hall gets a NEW link for it, stored on their row,
// and the old one stays live until an organiser runs `crew revoke`.
import { db } from './db.js'
import { parseCsv } from './csv.js'
import { checkEmail } from './email-check.js'
import { createLink } from './crew.js'

const norm = (v) => String(v ?? '').trim().replace(/\s+/g, ' ')
const slug = (v) => norm(v).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/**
 * Reads the CSV. Header names are case-insensitive; `name` and `email` must be
 * there. A row that cannot be used (no name, an address that is not one or looks
 * mistyped, the same address twice) is left out and named by its row number,
 * counting data rows from 1.
 *
 * @returns {{ rows: { row: number, name: string, email: string, role: string, hall: string|null }[], invalid: { row: number, reason: string }[], total: number }}
 */
export function parseVolunteerCsv(text, { domains } = {}) {
  const records = parseCsv(text).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase(), v])))
  const header = Object.keys(records[0] || {})
  if (records.length && (!header.includes('name') || !header.includes('email'))) {
    throw new Error('the header row must have name and email columns (and may have role and hall)')
  }
  const rows = []
  const invalid = []
  const seen = new Map()
  records.forEach((r, i) => {
    const row = i + 1
    const bad = (reason) => invalid.push({ row, reason })
    const name = norm(r.name)
    const email = norm(r.email)
    if (!name) return bad('no name')
    if (!email) return bad(`no email for ${name}`)
    const check = checkEmail(email, { domains })
    if (!check.ok) return bad(check.suggestion ? `${email} looks mistyped (did you mean ${check.suggestion}?)` : `${email} is not an email address`)
    const dup = seen.get(email.toLowerCase())
    if (dup) return bad(`${email} is already on row ${dup}`)
    seen.set(email.toLowerCase(), row)
    rows.push({ row, name, email, role: norm(r.role) || 'volunteer', hall: norm(r.hall) || null })
  })
  return { rows, invalid, total: records.length }
}

/**
 * Writes volunteers, idempotently. `hall` must name a hall of the event (by key);
 * a row naming one that does not exist is returned in `invalid`, not stored.
 * With `dryRun` nothing is written and the counts say what would happen.
 *
 * @returns {Promise<{ added: number, updated: number, unchanged: number, links: number, movedLinks: number,
 *   moved: { name: string, from: string, to: string, oldId: string }[], revoked: string[], reconfirmed: number, invalid: { row: number, reason: string }[] }>}
 */
export async function applyVolunteers(eventSlug, rows, { source = 'csv', dryRun = false } = {}) {
  const sql = db()
  const halls = new Set((await sql`select key from halls where event_slug = ${eventSlug}`).map((h) => h.key))
  const existing = new Map((await sql`select * from volunteers where event_slug = ${eventSlug}`).map((v) => [v.email.toLowerCase(), v]))
  const keys = new Set([...existing.values()].map((v) => v.key))
  const out = { added: 0, updated: 0, unchanged: 0, links: 0, movedLinks: 0, moved: [], revoked: [], reconfirmed: 0, invalid: [] }
  for (const r of rows) {
    if (r.hall && !halls.has(r.hall)) {
      out.invalid.push({ row: r.row, reason: `${eventSlug} has no hall "${r.hall}" for ${r.name}. Import the agenda first (community-agent agenda import).` })
      continue
    }
    const have = existing.get(r.email.toLowerCase())
    let linkId = have?.crew_link_id ?? null
    let mint = false
    if (r.hall) {
      const link = linkId ? (await sql`select scope, revoked_at from crew_links where id = ${linkId}`)[0] : null
      if (link?.revoked_at != null) out.revoked.push(r.name)
      else if (!link) mint = true
      else if (link.scope !== r.hall) {
        mint = true
        out.movedLinks++
        out.moved.push({ name: r.name, from: link.scope, to: r.hall, oldId: linkId })
      }
    }
    if (mint) out.links++
    const withdrawn = have && have.status !== 'confirmed'
    if (withdrawn) out.reconfirmed++
    const same = have && have.name === r.name && have.role === r.role && !withdrawn && !mint
    if (!have) out.added++
    else if (same) out.unchanged++
    else out.updated++
    if (dryRun || same) continue

    if (mint) {
      linkId = (await createLink({ eventSlug, role: 'hall', scope: r.hall, label: r.name })).id
    }
    if (have) {
      await sql`
        update volunteers set name = ${r.name}, role = ${r.role}, status = 'confirmed', crew_link_id = ${linkId}
        where id = ${have.id}`
    } else {
      let key = slug(r.name) || 'volunteer'
      for (let n = 2; keys.has(key); n++) key = `${slug(r.name) || 'volunteer'}-${n}`
      keys.add(key)
      await sql`
        insert into volunteers (event_slug, key, name, email, role, source, status, crew_link_id)
        values (${eventSlug}, ${key}, ${r.name}, ${r.email}, ${r.role}, ${source}, 'confirmed', ${linkId})`
    }
  }
  return out
}

/** Confirmed volunteers of one event, in the order they were added. */
export async function listVolunteers(eventSlug) {
  return await db()`
    select v.key, v.name, v.email, v.role, v.source, v.status, v.crew_link_id,
           (l.id is not null) as link_live
    from volunteers v
    left join crew_links l on l.id = v.crew_link_id and l.revoked_at is null
    where v.event_slug = ${eventSlug} and v.status = 'confirmed'
    order by v.id`
}
