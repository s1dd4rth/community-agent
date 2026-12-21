import { useState, useEffect, useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'

// The post-event feedback form. Opened from an email, on a phone, days later,
// by somebody who owes you nothing.
//
// Four things this page arrived with, all of which survive the move:
//
// NOTHING IS REQUIRED AND SEND IS ALWAYS ENABLED. A form that demands answers is
// a form people abandon at question three, and a partial answer is worth more
// than none. Every field can be skipped.
//
// NO LOGIN. The link carries the code and its signature, so it knows who is
// answering without asking anyone to remember a password four days after an
// event. Asking several hundred people to sign in to answer five questions is
// how you get a forty-response sample and conclude the wrong things from it.
//
// IT NEVER CLAIMS A SAVE IT DID NOT GET. fetch does not throw on a 4xx, and the
// obvious version of this clears the form on any response at all — people watch
// their answers vanish and believe they were filed. The answers stay on screen
// until the server says ok, and BOTH r.ok and d.ok are checked.
//
// A BROKEN LINK SAYS WHAT TO DO. 256 people once received links signed with the
// wrong key; every one of them landed on a dead end. The failure names itself
// and offers the reply that fixes it, because the person reading it did nothing
// wrong and has no way to know that.
//
// Plain elements rather than the design system, deliberately: this is the one
// page reached by people who have never seen anything else we made, on whatever
// phone they own, and it should be legible before it is anything else.

const C = {
  bg: '#fbfbf9', card: '#fff', line: '#e3e3dd', text: '#17191c', dim: '#5b6069',
  accent: '#26415e', bad: '#c5221f',
}

const first = (name) => String(name || '').trim().split(/\s+/)[0]

export default function Feedback() {
  const [params] = useSearchParams()
  // A pass link carries `k` (reg:<id>); a hackathon participant link keeps `c`.
  const pass = (params.get('k') || '').trim()
  const code = (params.get('c') || '').trim()
  const query = pass ? `k=${encodeURIComponent(pass)}` : `c=${encodeURIComponent(code)}`
  const sig = (params.get('s') || '').trim()

  const [state, setState] = useState({ status: 'loading' })
  const [ratings, setRatings] = useState({})
  const [answers, setAnswers] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if ((!pass && !code) || !sig) {
      setState({
        status: 'dead',
        message: 'The link is incomplete — it was probably cut in half by the mail app. '
          + 'Try opening it from the email again.',
      })
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const r = await fetch(`/api/feedback?${query}&s=${encodeURIComponent(sig)}`)
        const d = await r.json().catch(() => ({}))
        if (cancelled) return
        if (!r.ok || !d.ok) {
          setState({
            status: 'dead',
            message: r.status === 404
              ? 'We cannot find that link. It may be from a different event, or feedback may not be open for it.'
              : 'That link is not valid. This is our fault rather than yours — '
                + 'reply to the email you got it from and we will send a working one.',
          })
          return
        }
        setState({ status: 'ready', questions: d.questions, who: { name: d.name }, answered: d.answered, eventTitle: d.eventTitle })
      } catch {
        if (!cancelled) {
          setState({ status: 'dead', message: 'Could not reach us just now. Try again in a minute.' })
        }
      }
    })()
    return () => { cancelled = true }
  }, [pass, code, query, sig])

  const submit = useCallback(async () => {
    setSaving(true)
    setError(null)
    try {
      const r = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(pass ? { k: pass } : { code }), sig, ratings, answers }),
      })
      const d = await r.json().catch(() => ({}))
      // fetch does not throw on 4xx. Checking both is the difference between a
      // person believing they were heard and actually being heard.
      if (!r.ok || !d.ok) {
        setSaving(false)
        setError('That did not save. Your answers are still here — press Send again.')
        return
      }
      setDone(true)
    } catch {
      setSaving(false)
      setError('That did not save. Your answers are still here — press Send again.')
    }
  }, [pass, code, sig, ratings, answers])

  const page = (children) => (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text }}>
      <div style={{ maxWidth: '38rem', margin: '0 auto', padding: '3rem 1.25rem 5rem' }}>{children}</div>
    </div>
  )

  if (state.status === 'loading') return page(<p style={{ color: C.dim }}>One moment…</p>)

  if (state.status === 'dead') {
    return page(
      <>
        <h1 style={{ fontSize: 26, margin: '0 0 10px' }}>That link did not work</h1>
        <p style={{ color: C.dim, lineHeight: 1.6, margin: '0 0 14px' }}>{state.message}</p>
        <p style={{ color: C.dim, lineHeight: 1.6 }}>
          Nothing is wrong on your side, and we would still like to hear from you.
        </p>
      </>,
    )
  }

  if (done) {
    return page(
      <>
        <h1 style={{ fontSize: 26, margin: '0 0 10px' }}>Thank you — that is genuinely useful.</h1>
        <p style={{ color: C.dim, lineHeight: 1.6, margin: '0 0 12px' }}>
          We read every one of these, and the things people say here are what change the next
          event. Nothing else in the running of it has that effect.
        </p>
        <p style={{ color: C.dim, lineHeight: 1.6 }}>
          See you at the next one{state.who?.name ? `, ${first(state.who.name)}` : ''}.
        </p>
      </>,
    )
  }

  const { questions, who, answered, eventTitle } = state

  return page(
    <>
      <h1 style={{ fontSize: 26, margin: '0 0 8px' }}>{eventTitle ? `How was ${eventTitle}?` : 'How was it?'}</h1>
      <p style={{ color: C.dim, lineHeight: 1.6, margin: '0 0 6px' }}>
        A few quick questions. Skip anything you like — a partial answer is worth far
        more to us than none.
      </p>
      <p style={{ color: C.dim, fontSize: 13.5, margin: '0 0 24px' }}>
        Answering as {who?.name || code || 'a guest'}.
        {answered && ' You have answered before; sending again replaces it.'}
      </p>

      {(questions.ratings || []).map(([id, label]) => (
        <div key={id} style={{ padding: '14px 0', borderTop: `1px solid ${C.line}` }}>
          <div style={{ marginBottom: 8 }}>{label}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {[1, 2, 3, 4, 5].map((n) => {
              const on = ratings[id] === n
              return (
                <button
                  key={n}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${label}: ${n} out of 5`}
                  // Tapping the same number again clears it. Somebody who
                  // mis-taps must be able to get back to "no answer" rather
                  // than being forced into a rating they do not mean.
                  onClick={() => setRatings((r) => ({ ...r, [id]: r[id] === n ? undefined : n }))}
                  style={{
                    flex: 1, padding: '12px 0', fontSize: 16, fontWeight: 600,
                    borderRadius: 10, cursor: 'pointer',
                    border: `1px solid ${on ? C.accent : C.line}`,
                    background: on ? C.accent : C.card,
                    color: on ? '#fff' : C.text,
                  }}
                >
                  {n}
                </button>
              )
            })}
          </div>
        </div>
      ))}

      {(questions.open || []).map(([id, label]) => (
        <div key={id} style={{ padding: '14px 0', borderTop: `1px solid ${C.line}` }}>
          <label htmlFor={`q-${id}`} style={{ display: 'block', marginBottom: 8 }}>{label}</label>
          <textarea
            id={`q-${id}`}
            rows={3}
            value={answers[id] || ''}
            onChange={(e) => setAnswers((a) => ({ ...a, [id]: e.target.value }))}
            style={{
              width: '100%', padding: 12, fontSize: 16, borderRadius: 10,
              border: `1px solid ${C.line}`, background: C.card, color: C.text,
              fontFamily: 'inherit', resize: 'vertical',
            }}
          />
        </div>
      ))}

      {error && (
        <p style={{ color: C.bad, background: '#fce8e6', padding: '10px 12px', borderRadius: 8, marginTop: 16 }}>
          {error}
        </p>
      )}

      {/* Never disabled. A form that demands answers is a form people abandon,
          and a Send that cannot be pressed is indistinguishable from a broken
          page on a phone. */}
      <button
        type="button"
        onClick={submit}
        style={{
          width: '100%', marginTop: 22, padding: '15px 18px', fontSize: 16.5, fontWeight: 600,
          borderRadius: 10, border: 'none', cursor: 'pointer',
          background: C.accent, color: '#fff', opacity: saving ? 0.7 : 1,
        }}
      >
        {saving ? 'Sending…' : 'Send'}
      </button>
    </>,
  )
}
