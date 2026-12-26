// Importing buyers from a ticketing tool's CSV export.
//
// Paid events sell tickets elsewhere; the buyers arrive here as registrations
// and everything after that (check-in, badges, mail) treats them like anyone
// who signed up on the site.
//
// IDEMPOTENT BY CONSTRUCTION. Every row gets an external id of
// `<source>:<eventSlug>:<ticketId>`, and the table's unique external_id plus
// `on conflict do nothing` means the same file can be imported twice, or a
// fresh export (older rows plus late buyers) over an old one, and only the new
// buyers are added. The event and the source are in the key on purpose: ticket
// 1001 in two events, or the same id from two tools, are different tickets.
import { db } from './db.js'
import { checkEmail } from './email-check.js'

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, '')

// A mapping names the export's columns. Lookup ignores case and spacing, so
// " email " in a hand-edited sheet still finds `Email`.
function reader(row) {
  const byKey = new Map(Object.entries(row).map(([k, v]) => [norm(k), v]))
  return (column) => String(byKey.get(norm(column)) ?? '').trim()
}

/**
 * Headers that read as the same column once case and spacing are ignored —
 * "Email" and "E mail", say. Lookup keeps only the last of them, so the other
 * column's values are silently not read.
 * @returns {{ key: string, headers: string[] }[]}
 */
export function headerCollisions(rows) {
  const byKey = new Map()
  for (const h of Object.keys(rows[0] || {})) {
    const k = norm(h)
    byKey.set(k, [...(byKey.get(k) || []), h])
  }
  return [...byKey].filter(([, hs]) => hs.length > 1).map(([key, headers]) => ({ key, headers }))
}

/**
 * @param {{ eventSlug: string, rows: Record<string,string>[], mapping: object, domains?: string[] }} input
 *   `domains` is site.emailDomains, the same near-miss list the sign-up forms use.
 * @returns {Promise<{ source: string, eventSlug: string, total: number, add: object[], already: number,
 *   collisions: { key: string, headers: string[] }[],
 *   invalid: { row: number, reason: string, email?: string }[],
 *   typos: { row: number, email: string, suggestion: string }[] }>}
 *   Row numbers count data rows from 1, not counting the header.
 */
export async function planImport({ eventSlug, rows, mapping, domains = [] }) {
  const { email: emailCol, name: nameCol, ticketId: idCol } = mapping.columns || {}
  if (!mapping.source || !emailCol || !nameCol || !idCol) {
    throw new Error('A mapping needs "source" and columns.email, columns.name and columns.ticketId.')
  }
  const nameCols = [].concat(nameCol)
  const prefix = `${mapping.source}:${eventSlug}:`

  const seen = new Map()
  const ids = new Set()
  const candidates = []
  const invalid = []
  const typos = []

  rows.forEach((raw, i) => {
    const row = i + 1
    const get = reader(raw)
    const ticketId = get(idCol)
    if (!ticketId) { invalid.push({ row, reason: 'no ticket id' }); return }
    // Counted over every row that has an id, valid or not, so one bad row
    // cannot shift the suffixes of the rows after it between imports.
    const n = (seen.get(ticketId) ?? 0) + 1
    seen.set(ticketId, n)
    const externalId = `${prefix}${ticketId}${n > 1 ? `-${n}` : ''}`

    if (ids.has(externalId)) { invalid.push({ row, reason: 'duplicate ticket id' }); return }
    ids.add(externalId)

    const email = get(emailCol)
    if (!email) { invalid.push({ row, reason: 'no email' }); return }
    const name = nameCols.map(get).filter(Boolean).join(' ')
    if (!name) { invalid.push({ row, reason: 'no name', email }); return }
    const checked = checkEmail(email, domains.length ? { domains } : {})
    if (!checked.ok && checked.reason === 'syntax') { invalid.push({ row, reason: 'not an email address', email }); return }
    if (!checked.ok) typos.push({ row, email, suggestion: checked.suggestion })

    const payload = {}
    for (const k of mapping.keep || []) { const v = get(k); if (v) payload[k] = v }
    candidates.push({ row, externalId, email, name, payload })
  })

  const have = new Set((await db()`select external_id from registrations where starts_with(external_id, ${prefix})`)
    .map((r) => r.external_id))
  const add = candidates.filter((c) => !have.has(c.externalId))
  return {
    source: mapping.source, eventSlug, total: rows.length,
    add, already: candidates.length - add.length, invalid, typos,
    collisions: headerCollisions(rows),
  }
}

/** Insert the plan's rows. A row that appeared since the plan was made is skipped, not an error. */
export async function applyImport(plan) {
  const sql = db()
  let added = 0
  for (const r of plan.add) {
    const got = await sql`
      insert into registrations (external_id, email, name, event_slug, payload, source, status)
      values (${r.externalId}, ${r.email}, ${r.name}, ${plan.eventSlug}, ${JSON.stringify(r.payload)}, ${plan.source}, 'confirmed')
      on conflict (external_id) do nothing
      returning id`
    added += got.length
  }
  return { added }
}
