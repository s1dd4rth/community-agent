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
}

export async function alreadySent(kind, key) {
  const sql = db()
  const rows = await sql`
    select provider_id, sent_at from mail_sends
    where kind = ${kind} and recipient_key = ${String(key)} limit 1`
  return rows[0] || null
}

export async function recordSend(kind, key, providerId) {
  const sql = db()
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
