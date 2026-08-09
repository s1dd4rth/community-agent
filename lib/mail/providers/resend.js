// Resend. Has a real batch endpoint, so sendBatch is worth implementing.
export const name = 'resend'
const API = 'https://api.resend.com'

const payload = (m) => ({
  from: m.from,
  to: [].concat(m.to),
  ...(m.cc?.length ? { cc: [].concat(m.cc) } : {}),
  ...(m.replyTo ? { reply_to: m.replyTo } : {}),
  subject: m.subject,
  ...(m.text ? { text: m.text } : {}),
  ...(m.html ? { html: m.html } : {}),
  ...(m.tags ? { tags: Object.entries(m.tags).map(([k, v]) => ({ name: k, value: String(v) })) } : {}),
})

async function post(path, body, key) {
  // 429 is expected at volume and is not an error — it is the API asking us to
  // slow down. Backing off and retrying is the difference between "sent 400"
  // and "sent 213 and threw".
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (r.status === 429 || r.status >= 500) {
      await new Promise((res) => setTimeout(res, 500 * 2 ** attempt))
      continue
    }
    const data = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(`resend ${r.status}: ${JSON.stringify(data).slice(0, 200)}`)
    return data
  }
  throw new Error('resend: still rate-limited after 5 attempts')
}

export async function send(message, { apiKey }) {
  const d = await post('/emails', payload(message), apiKey)
  return { id: d.id }
}

export async function sendBatch(messages, { apiKey }) {
  const out = []
  // 100 is Resend's documented ceiling per batch call.
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100)
    const d = await post('/emails/batch', chunk.map(payload), apiKey)
    out.push(...(d.data || []).map((x) => ({ id: x.id })))
  }
  return out
}
