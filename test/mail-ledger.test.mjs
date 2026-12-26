// The send-once ledger must record what WENT, not what was attempted.
//
// This is the highest-consequence bug the mail layer can have, and it is not
// obvious from reading the happy path. A row in mail_sends is a promise never
// to send that message again. Write one for a message that failed and you have
// not merely miscounted — you have guaranteed that person never receives it,
// and the guard designed to protect them is what does the damage. Worse, the
// run reports success, so nobody goes looking.
//
// It happened in the predecessor at full scale: a batch sender printed "9 sent"
// from a template that never inspected a single result, while all nine had
// failed. The count was a claim, not an observation.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { _setDbForTests, _resetForTests } = await import('../lib/db.js')

// Records inserts into mail_sends, answers "already sent?" from that set.
function ledgerDb() {
  const rows = []
  const sql = (strings, ...vals) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim()
    if (/information_schema\.columns/i.test(q)) return Promise.resolve([{ n: 1 }]) // the subjects column is there
    if (/insert into mail_sends/i.test(q)) { rows.push({ kind: vals[0], key: vals[1], id: vals[2] }); return Promise.resolve([]) }
    if (/select provider_id, sent_at(, subjects)? from mail_sends/i.test(q)) {
      const hit = rows.find((r) => r.kind === vals[0] && r.key === vals[1])
      return Promise.resolve(hit ? [{ provider_id: hit.id, sent_at: new Date() }] : [])
    }
    return Promise.resolve([])
  }
  sql.rows = rows
  return sql
}

// The provider is driven through a fetch seam rather than by reassigning
// exports, which ESM does not allow.
function stubFetch(sequence) {
  let i = 0
  return async () => {
    const next = sequence[i++] ?? sequence[sequence.length - 1]
    return {
      status: next.status ?? 200,
      ok: (next.status ?? 200) < 400,
      headers: { get: (k) => next.headers?.[k.toLowerCase()] ?? null },
      json: async () => next.body ?? {},
      text: async () => JSON.stringify(next.body ?? {}),
    }
  }
}

test('a message the provider never confirmed is NOT written to the ledger', async () => {
  const sql = ledgerDb()
  _setDbForTests(sql)
  try {
    const { sendBatch } = await import('../lib/mail/providers/resend.js')
    // Two messages, one id back — the count mismatch means neither is confirmed.
    const out = await sendBatch(
      [{ to: ['a@b.c'], subject: 's', text: 't' }, { to: ['d@e.f'], subject: 's', text: 't' }],
      { apiKey: 'k', fetchImpl: stubFetch([{ body: { data: [{ id: 'em_1' }] } }]), sleep: async () => {} },
    )
    const { recordSend, alreadySent } = await import('../lib/mail/sends.js')
    for (const r of out) if (r.id) await recordSend('welcome', 'someone', r.id)

    assert.equal(sql.rows.length, 0, 'nothing confirmed, so nothing recorded')
    assert.equal(await alreadySent('welcome', 'a@b.c'), null,
      'the address must stay eligible for a re-run — this is the whole point')
  } finally { _resetForTests() }
})

test('a confirmed send IS recorded, and blocks a second attempt', async () => {
  const sql = ledgerDb()
  _setDbForTests(sql)
  try {
    const { recordSend, alreadySent } = await import('../lib/mail/sends.js')
    await recordSend('welcome', 'a@b.c', 'em_42')
    const prior = await alreadySent('welcome', 'a@b.c')
    assert.equal(prior.provider_id, 'em_42')
    assert.equal(sql.rows.length, 1)
  } finally { _resetForTests() }
})

test('the ledger key is the identity, so two kinds to one person are independent', async () => {
  const sql = ledgerDb()
  _setDbForTests(sql)
  try {
    const { recordSend, alreadySent } = await import('../lib/mail/sends.js')
    await recordSend('welcome', 'a@b.c', 'em_1')
    assert.equal(await alreadySent('thankyou', 'a@b.c'), null)
    await recordSend('thankyou', 'a@b.c', 'em_2')
    assert.equal(sql.rows.length, 2)
  } finally { _resetForTests() }
})
