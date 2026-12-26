// The send-once ledger.
//
// One table replaces the six *_emailed_at columns its predecessor accumulated
// — welcome_, detail_, close_, mixer_, reconfirm_, workshop_. Each was added
// when somebody remembered; the seventh send would have needed a seventh
// column and a migration on event day.
//
// The unique index is the mechanism, not the bookkeeping. Exactly as
// scans_once_idx made an offline scan queue safe to replay, this makes any send
// script safe to re-run: a duplicate simply loses.
import { db } from '../db.js'

export async function ensureMailModel() {
  const sql = db()
  await sql`
    create table if not exists mail_sends (
      id           bigint generated always as identity primary key,
      kind         text not null,
      recipient_key text not null,
      provider_id  text,
      sent_at      timestamptz not null default now()
    )`
  await sql`create unique index if not exists mail_sends_once_idx on mail_sends (kind, recipient_key)`
  // What an email CARRIED, as a JSON array of subjects ("reg:10"), for the sends
  // whose content grows after the first mail: a certificate email lists the
  // passes an address holds, and a later pass must still be sent. No other
  // field fits (kind and recipient_key are the once-key; provider_id is the
  // provider's), and null means "not recorded", which every older row is.
  await sql`alter table mail_sends add column if not exists subjects text`
  subjectsKnown = true
}

// The server never runs setup, so a database that has not been through it again
// since `subjects` was added has no such column. Every read and write of it
// asks first. Only a "yes" is remembered: a "no" is asked again, so a setup run
// while the process is up is noticed, and the cost is one catalogue lookup.
let subjectsKnown = false
export const _resetSubjectsColumnForTests = () => { subjectsKnown = false }

/** Whether mail_sends has its `subjects` column (see ensureMailModel). */
export async function hasSubjectsColumn() {
  if (subjectsKnown) return true
  const [r] = await db()`
    select count(*)::int as n from information_schema.columns
    where table_schema = current_schema() and table_name = 'mail_sends' and column_name = 'subjects'`
  subjectsKnown = r.n > 0
  return subjectsKnown
}

export async function alreadySent(kind, key) {
  const sql = db()
  const rows = (await hasSubjectsColumn())
    ? await sql`
        select provider_id, sent_at, subjects from mail_sends
        where kind = ${kind} and recipient_key = ${String(key)} limit 1`
    : await sql`
        select provider_id, sent_at from mail_sends
        where kind = ${kind} and recipient_key = ${String(key)} limit 1`
  return rows[0] || null
}

/** The subjects a ledger row's email carried, or null when it did not record them. */
export const carried = (row) => {
  try {
    const list = row?.subjects == null ? null : JSON.parse(row.subjects)
    return Array.isArray(list) ? list : null
  } catch { return null }
}

/**
 * Whether an earlier email already carried every one of `covers`. A row that
 * never recorded its subjects (sent before this column) is taken to have
 * carried everything: the safe reading is not to mail somebody twice.
 */
export const coversAll = (row, covers) => {
  const list = carried(row)
  return list === null || covers.every((c) => list.includes(c))
}

export async function recordSend(kind, key, providerId, subjects) {
  const sql = db()
  if (subjects && (await hasSubjectsColumn())) {
    // A top-up: the row now says which subjects have been mailed in all, and
    // which email was the latest. Still one row per address.
    const prior = carried(await alreadySent(kind, key)) || []
    const all = JSON.stringify([...new Set([...prior, ...subjects])])
    await sql`
      insert into mail_sends (kind, recipient_key, provider_id, subjects)
      values (${kind}, ${String(key)}, ${providerId || null}, ${all})
      on conflict (kind, recipient_key) do update
        set provider_id = excluded.provider_id, sent_at = now(), subjects = excluded.subjects`
    return
  }
  // on conflict do nothing: two processes racing the same send is a tie the
  // database settles, not something the caller has to lock around.
  await sql`
    insert into mail_sends (kind, recipient_key, provider_id)
    values (${kind}, ${String(key)}, ${providerId || null})
    on conflict (kind, recipient_key) do nothing`
}

/** Everything sent of one kind — for "who got the welcome mail" questions. */
export async function sentOf(kind) {
  const sql = db()
  return sql`select recipient_key, provider_id, sent_at from mail_sends
             where kind = ${kind} order by sent_at`
}
