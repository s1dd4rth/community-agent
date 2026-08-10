// Public: no bearer token. The signed link IS the credential.
import { get, post, json } from '../router.js'
import { checkLink, questions, submit } from '../../feedback.js'
import { db } from '../../db.js'

const bad = () => json({ ok: false, error: 'bad_link' }, 401)

get('/api/feedback', async (_req, url) => {
  const c = (url.searchParams.get('c') || '').toUpperCase().trim()
  const s = url.searchParams.get('s') || ''
  if (!c || !checkLink(c, s)) return bad()
  const sql = db()
  const [p] = await sql`select code, name from participants where upper(code) = upper(${c}) limit 1`
  if (!p) return json({ ok: false, error: 'unknown' }, 404)
  const [done] = await sql`select at from feedback where subject_key = ${c}`
  return json({ ok: true, name: p.name, answered: done?.at || null, questions: await questions() })
})

post('/api/feedback', async (req) => {
  const b = await req.json().catch(() => ({}))
  const c = String(b.code || '').toUpperCase().trim()
  if (!c || !checkLink(c, b.sig)) return bad()
  return json(await submit(c, { role: b.role, ratings: b.ratings, answers: b.answers }))
})
