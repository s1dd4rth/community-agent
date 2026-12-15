import { useState, useCallback, useEffect, useRef } from 'react'
import { forEvent } from '../lib/events.jsx'

// Registration. The first thing anybody sees, and the one screen where every
// extra question costs you people.
//
// TWO REQUIRED FIELDS. Name and email, because those are the two without which
// a registration is a row nobody can ever contact. Everything else is optional
// and says so. The temptation on this page is always to ask one more thing
// while you have their attention — t-shirt size, dietary needs, year of study,
// whether they need accommodation — and every one of them is asked of a
// thousand people to serve a decision you have not made yet. Ask the narrowest
// question that changes what you do, and ask the rest later of the far smaller
// group it actually applies to.
//
// IT DOES NOT PROMISE A PLACE. Registering is not being accepted, and a
// confirmation that reads like an acceptance is one you have to walk back by
// email to several hundred people.
//
// IT NEVER CLAIMS A SAVE IT DID NOT GET. fetch does not throw on a 4xx.
//
// Plain elements, like the other participant screens: this is reached from a
// poster, a WhatsApp forward and a QR code, on whatever phone somebody owns.

const C = {
  bg: '#fbfbf9', card: '#fff', line: '#e3e3dd', text: '#17191c', dim: '#5b6069',
  accent: '#26415e', bad: '#c5221f',
}

const field = {
  width: '100%', padding: 13, fontSize: 16, borderRadius: 10,
  border: `1px solid ${C.line}`, background: C.card, color: C.text,
  fontFamily: 'inherit', boxSizing: 'border-box',
}

function Register({ event }) {
  const [form, setForm] = useState({ name: '', email: '', institution: '', phone: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  // Set when the server thinks the address has a typo; holds its suggestion.
  const [typo, setTypo] = useState(null)

  const suggestionButton = useRef(null)
  // Move focus to the question when it appears, so a keyboard or screen-reader
  // user lands on it instead of searching for what changed.
  useEffect(() => { if (typo) suggestionButton.current?.focus() }, [typo])

  // Editing the address withdraws the question: it was about the old text.
  const set = (k) => (e) => {
    if (k === 'email') setTypo(null)
    setForm((f) => ({ ...f, [k]: e.target.value }))
  }

  // `override` carries the answer to "did you mean": a replacement address, or
  // confirmEmail to keep exactly what was typed.
  const submit = useCallback(async (e, override = {}) => {
    e?.preventDefault?.()
    const name = form.name.trim()
    const email = (override.email ?? form.email).trim()
    // Checked here so the message arrives without a round trip, and checked
    // again on the server because this one can be skipped.
    if (!name || !email) {
      setError('We need a name and an email address — everything else is optional.')
      return
    }
    setBusy(true)
    setError(null)
    setTypo(null)
    try {
      const r = await fetch('/api/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          email,
          ...(override.confirmEmail ? { confirmEmail: true } : {}),
          // The event this form is for: /register?event=<slug>, the only one
          // that can take it, or the one chosen before the form appeared.
          event: event || undefined,
          // Anything beyond name and email travels in payload, unmodified.
          // The registrations table keeps exactly what the form gave it.
          payload: {
            institution: form.institution.trim() || undefined,
            phone: form.phone.trim() || undefined,
          },
        }),
      })
      const d = await r.json().catch(() => ({}))
      if (d.error === 'email_typo' && d.suggestion) {
        setBusy(false)
        setTypo({ suggestion: d.suggestion, typed: email })
        return
      }
      if (!r.ok || !d.ok) {
        setBusy(false)
        setError(d.error === 'name_and_email_required'
          ? 'We need a name and an email address.'
          : 'That did not go through. Nothing has been lost — press Register again.')
        return
      }
      setDone({ name, email })
    } catch {
      setBusy(false)
      setError('Could not reach us — you may be offline. Try again when you have signal.')
    }
  }, [form, event])

  const page = (children) => (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text }}>
      <div style={{ maxWidth: '34rem', margin: '0 auto', padding: '3rem 1.25rem 5rem' }}>{children}</div>
    </div>
  )

  if (done) {
    return page(
      <>
        <h1 style={{ fontSize: 26, margin: '0 0 10px' }}>You are registered</h1>
        <p style={{ color: C.dim, lineHeight: 1.6, margin: '0 0 12px' }}>
          We have you as {done.name}, at {done.email}. Everything from here arrives at that
          address, so if it is wrong, tell us now rather than later.
        </p>
        {/* Deliberately not "see you there". Registering is not a place, and a
            confirmation that implies one has to be walked back by email. */}
        <p style={{ color: C.dim, lineHeight: 1.6 }}>
          You do not need to do anything else yet. We will write to you with what happens next.
        </p>
      </>,
    )
  }

  return page(
    <form onSubmit={submit} noValidate>
      <h1 style={{ fontSize: 27, margin: '0 0 8px' }}>Register</h1>
      <p style={{ color: C.dim, lineHeight: 1.6, margin: '0 0 26px' }}>
        Two things are required. The rest helps us plan and you can skip all of it.
      </p>

      {typo && (
        <div role="alert" style={{
          background: '#fff8e1', border: '1px solid #f0d98c', padding: '12px 14px',
          borderRadius: 8, marginBottom: 18, lineHeight: 1.55,
        }}>
          <p style={{ margin: '0 0 10px' }}>
            Did you mean <strong>{typo.suggestion}</strong>?
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button" disabled={busy} ref={suggestionButton}
              onClick={() => {
                setForm((f) => ({ ...f, email: typo.suggestion }))
                submit(null, { email: typo.suggestion })
              }}
              style={{ padding: '10px 14px', fontSize: 15, borderRadius: 8, border: 'none',
                cursor: 'pointer', background: C.accent, color: '#fff' }}
            >
              Use {typo.suggestion}
            </button>
            <button
              type="button" disabled={busy}
              onClick={() => submit(null, { confirmEmail: true })}
              style={{ padding: '10px 14px', fontSize: 15, borderRadius: 8,
                border: `1px solid ${C.line}`, cursor: 'pointer', background: C.card, color: C.text }}
            >
              Keep {typo.typed}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" style={{
          color: C.bad, background: '#fce8e6', padding: '10px 12px',
          borderRadius: 8, marginBottom: 18, lineHeight: 1.55,
        }}>
          {error}
        </p>
      )}

      <div style={{ marginBottom: 18 }}>
        <label htmlFor="name" style={{ display: 'block', fontWeight: 600, marginBottom: 6 }}>
          Your name
        </label>
        <input
          id="name" value={form.name} onChange={set('name')}
          autoComplete="name" required style={field}
        />
      </div>

      <div style={{ marginBottom: 18 }}>
        <label htmlFor="email" style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
          Email
        </label>
        <p id="email-hint" style={{ color: C.dim, fontSize: 13.5, margin: '0 0 6px', lineHeight: 1.5 }}>
          Everything reaches you here, including the link to your team page.
        </p>
        <input
          id="email" type="email" value={form.email} onChange={set('email')}
          aria-describedby="email-hint"
          autoComplete="email" inputMode="email"
          autoCapitalize="off" autoCorrect="off" spellCheck="false"
          required style={field}
        />
      </div>

      <div style={{ marginBottom: 18 }}>
        <label htmlFor="institution" style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
          Where you study or work <span style={{ fontWeight: 400, color: C.dim }}>— optional</span>
        </label>
        {/* Teams that cross institutions are normal and welcome, and this field
            has been misread as a grouping instruction before now. */}
        <p id="institution-hint" style={{ color: C.dim, fontSize: 13.5, margin: '0 0 6px', lineHeight: 1.5 }}>
          Only used for planning. Your team can be from anywhere, and mixed teams are welcome.
        </p>
        <input
          id="institution" value={form.institution} onChange={set('institution')}
          aria-describedby="institution-hint" autoComplete="organization" style={field}
        />
      </div>

      <div style={{ marginBottom: 26 }}>
        <label htmlFor="phone" style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
          Phone <span style={{ fontWeight: 400, color: C.dim }}>— optional</span>
        </label>
        <p id="phone-hint" style={{ color: C.dim, fontSize: 13.5, margin: '0 0 6px', lineHeight: 1.5 }}>
          Only for the day itself, if we cannot find you.
        </p>
        <input
          id="phone" type="tel" value={form.phone} onChange={set('phone')}
          aria-describedby="phone-hint" autoComplete="tel" inputMode="tel" style={field}
        />
      </div>

      <button
        type="submit"
        style={{
          width: '100%', padding: '15px 18px', fontSize: 16.5, fontWeight: 600,
          borderRadius: 10, border: 'none', cursor: 'pointer',
          background: C.accent, color: '#fff', opacity: busy ? 0.7 : 1,
        }}
      >
        {busy ? 'Registering…' : 'Register'}
      </button>
    </form>,
  )
}

// The event comes first: with several running the feature, the screen asks which.
export default forEvent(Register, 'registration', 'Register', 'light')
