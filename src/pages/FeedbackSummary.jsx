import { useState, useEffect, useCallback } from 'react'
import { forEvent, withEvent } from '../lib/events.jsx'
import { useTokenField } from '../lib/useTokenField.js'

// Reading the feedback.
//
// THE RESPONSE RATE IS THE HEADLINE, NOT A FOOTNOTE. Every number on this page
// is drawn from a fraction of the room. A page that opens with "4.7 — Check-in"
// invites a conclusion the sample cannot support, and post-event feedback is
// exactly where that mistake gets made and then quoted in a report for a year.
// Under thirty responses it says so in words and refuses to draw the bars.
//
// THE DISTRIBUTION SITS BESIDE EVERY MEAN. A 3.0 made of 1s and 5s is a
// different event from a 3.0 made of 3s: one has a problem to find and the
// other has a shrug. The low scores are the ones coloured in, because an
// average hides exactly the people you most needed to hear from.
//
// THE WORDS COME LAST AND ARE SHOWN IN FULL. The ratings tell you where to
// look; the sentences tell you what happened.

const KEY = 'feedback_token'
const TOO_FEW = 30

const C = {
  bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', text: '#f5f7fa', dim: '#9aa0a6',
  blue: '#4c8dff', ok: '#2ea24a', warn: '#d98218', bad: '#d13c34',
  // Present-but-unremarkable. Quieter than the reds and oranges, and still
  // obviously not the empty track — see barColour.
  //
  // Measured rather than picked. The first version of this was #4a5364, which
  // looked right on the monitor it was chosen on and sits at 2.18:1 against the
  // card. These bars are the only quantitative thing on the page once the mean
  // is withheld, so they are a graphical object needed to understand the
  // content and WCAG asks 3:1 for those. This clears it against both the card
  // (4.25) and the empty track (3.38) while staying well below warn at 5.75, so
  // a bad score still dominates the row.
  high: '#748099',
}

// The low scores are the ones coloured in: an average hides exactly the people
// you most needed to hear from.
//
// But "quiet" must not mean "indistinguishable from absent". This originally
// returned `line` for BOTH an empty bar and a 4 or 5, so on [0,0,2,6,6] the two
// bars holding six people each were the same grey as the two holding nobody,
// and the reader could not tell which end of the axis the room was standing at.
// Under thirty responses the mean is withheld, which makes these bars the only
// quantitative thing on the page — so the collision emptied the screen.
const barColour = (n, count) => {
  if (count === 0) return C.line
  if (n <= 2) return C.bad
  if (n === 3) return C.warn
  return C.high
}

const card = { background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: 16, marginBottom: 14 }
const note = { color: C.dim, fontSize: 13, lineHeight: 1.55, margin: '8px 0 0' }

// Colour follows the score, not the other way round: below 3.5 is a problem to
// go and find. Withheld entirely when the sample is too thin to carry a colour.
const meanColour = (mean, few) => {
  if (few || mean === null || mean === undefined) return C.dim
  if (mean < 3.5) return C.bad
  if (mean < 4.2) return C.warn
  return C.ok
}

function FeedbackSummary({ event }) {
  const [token, setToken] = useState(() => sessionStorage.getItem(KEY) || '')
  const tok = useTokenField()
  const [authError, setAuthError] = useState(null)
  const [d, setD] = useState(null)
  const [tab, setTab] = useState(0)

  const load = useCallback(async (tk) => {
    try {
      // Feedback is per event: pass on the one this page is for.
      const r = await fetch(withEvent('/api/feedback/summary', event), { headers: { Authorization: `Bearer ${tk}` } })
      if (r.status === 401) {
        sessionStorage.removeItem(KEY)
        setToken('')
        setAuthError('That token was not accepted.')
        return
      }
      const data = await r.json()
      if (!data.ok) throw new Error(data.error || 'failed')
      setD(data)
    } catch {
      setAuthError('Could not load. Check the connection and try again.')
    }
  }, [event])

  useEffect(() => { if (token) load(token) }, [token, load])

  if (!token) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 24 }}>
        <div style={{ maxWidth: 420, margin: '10vh auto' }}>
          <h1 style={{ fontSize: 22, margin: '0 0 4px', color: C.text }}>Feedback</h1>
          <p style={{ color: C.dim, fontSize: 13.5, margin: '0 0 18px' }}>
            What the answers say, against the number of people who were asked.
          </p>
          {authError && (
            <p style={{ background: '#3a1d1b', color: '#ff9d95', padding: '8px 12px', borderRadius: 8, marginBottom: 12 }}>
              {authError}
            </p>
          )}
          <input
            ref={tok.ref}
            type="password"
            value={tok.value}
            onChange={(e) => tok.setValue(e.target.value)}
            placeholder="Admin token"
            aria-label="Admin token"
            style={{
              width: '100%', padding: '13px 14px', borderRadius: 10, border: `1px solid ${C.line}`,
              background: C.card, color: C.text, fontSize: 16, marginBottom: 10,
            }}
          />
          <button
            type="button"
            onClick={() => {
              const v = tok.read()
              if (!v) { setAuthError('Enter the token first.'); return }
              sessionStorage.setItem(KEY, v)
              setAuthError(null)
              setToken(v)
            }}
            style={{
              width: '100%', padding: '14px 18px', borderRadius: 10, border: 'none',
              fontSize: 16, fontWeight: 600, cursor: 'pointer', background: C.blue, color: '#fff',
            }}
          >
            Read it
          </button>
        </div>
      </div>
    )
  }

  if (!d) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.dim, padding: 24 }}>
        <div style={{ maxWidth: 820, margin: '0 auto' }}>Loading…</div>
      </div>
    )
  }

  const few = d.responses < TOO_FEW
  const withText = (d.open || []).filter((o) => o.responses.length)
  const current = withText[Math.min(tab, Math.max(0, withText.length - 1))]

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text, paddingBottom: 40 }}>
      <div style={{ maxWidth: 820, margin: '0 auto', padding: '18px 16px' }}>
        <h1 style={{ fontSize: 22, margin: '0 0 18px', color: C.text }}>Feedback</h1>

        <div style={card}>
          <div style={{ fontSize: 30, fontWeight: 700 }}>
            {d.respondingInvited}
            <span style={{ fontSize: 16, fontWeight: 400, color: C.dim }}>
              {' '}of {d.invited} invited addresses{d.responseRate !== null && ` · ${d.responseRate}%`}
            </span>
          </div>
          <p style={note}>
            {d.respondingInvited} of {d.invited} addresses that were asked have answered. This
            denominator is the send ledger — invitations that actually went out, one per address,
            so a buyer with two passes counts once.
            {d.invited === 0 && ' Nothing has been sent yet, so there is no rate.'}
          </p>
          {/* The door's count, beside the ledger's, in its own unit: passes. null
              is "check-in was off", which is not the same as nobody came. */}
          <p style={note}>
            {d.checkedIn === null || d.checkedIn === undefined
              ? 'Not counted against check-in (check-in was off for this event).'
              : `${d.doorResponses} of ${d.checkedIn} passes checked in at the door have answered${d.checkedIn ? ` · ${Number(((d.doorResponses / d.checkedIn) * 100).toFixed(1))}%` : ''}.`}
          </p>
          <p style={note}>
            {d.responses} {d.responses === 1 ? 'response' : 'responses'} in all
            {d.codeResponses ? `, ${d.codeResponses} of them filed under a participant code (no separate denominator: those people are among the invited addresses)` : ''}.
          </p>
          {few && (
            <p style={{ ...note, color: C.warn }}>
              Fewer than {TOO_FEW} responses. The averages are hidden on purpose — read the words
              instead. A number this thin gets quoted for a year.
            </p>
          )}
          <p style={note}>
            Early responders hold stronger opinions in both directions; the middle of the
            distribution arrives late. Worth re-reading in a few days.
          </p>
        </div>

        <div style={card}>
          {(d.ratings || []).length === 0 && <p style={note}>No rating questions configured.</p>}

          {/* The axis, once. Five unlabelled bars are a decoration: nothing on
              the page said the left one was a 1, so the shape carried no
              direction and a bad score and a good one looked the same. */}
          {(d.ratings || []).length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingBottom: 6 }}>
              <div style={{ flex: '1 1 40%', minWidth: 130 }} />
              <div style={{ flex: '1 1 40%', display: 'flex', gap: 3 }}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <div key={n} style={{ flex: 1, textAlign: 'center', color: C.dim, fontSize: 11 }}>{n}</div>
                ))}
              </div>
              <div style={{ minWidth: 50 }} />
            </div>
          )}

          {(d.ratings || []).map((r) => (
            <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderTop: `1px solid ${C.line}` }}>
              <div style={{ flex: '1 1 40%', minWidth: 130 }}>{r.label}</div>
              {/* The distribution, not just the average. A 3.0 of 1s and 5s is a
                  different event from a 3.0 of 3s. */}
              <div style={{ flex: '1 1 40%', display: 'flex', gap: 3, alignItems: 'flex-end', height: 34 }}>
                {/* `spread` is an ARRAY indexed 0..4 for ratings 1..5, not an
                    object keyed by the rating. Coding it the other way renders
                    five empty bars and looks like nobody answered. */}
                {[1, 2, 3, 4, 5].map((n) => {
                  const count = r.spread?.[n - 1] ?? 0
                  const max = Math.max(1, ...(r.spread || [0]))
                  return (
                    <div
                      key={n}
                      title={`${count} rated ${n}`}
                      aria-label={`${count} rated ${n} out of 5`}
                      style={{
                        flex: 1,
                        // An empty bar is a 2px trace rather than a short bar:
                        // it should read as the floor of the chart, not as a
                        // small number of people.
                        height: count === 0 ? 2 : `${Math.max(8, (count / max) * 100)}%`,
                        borderRadius: 3,
                        background: barColour(n, count),
                      }}
                    />
                  )
                })}
              </div>
              <div style={{
                minWidth: 50, textAlign: 'right', fontSize: 21, fontWeight: 800,
                fontVariantNumeric: 'tabular-nums', color: meanColour(r.mean, few),
              }}>
                {few ? '·' : (r.mean ?? '—')}
              </div>
            </div>
          ))}
        </div>

        {withText.length > 0 ? (
          <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              {withText.map((o, i) => (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={i === tab}
                  onClick={() => setTab(i)}
                  style={{
                    padding: '8px 12px', borderRadius: 999, cursor: 'pointer', fontSize: 13.5,
                    border: `1px solid ${i === tab ? C.blue : C.line}`,
                    background: i === tab ? C.blue : C.card,
                    color: i === tab ? '#fff' : C.text,
                  }}
                >
                  {o.label} ({o.responses.length})
                </button>
              ))}
            </div>
            {/* Shown in full. Truncating the one place people said what actually
                happened defeats the point of asking. */}
            {current?.responses.map((t, i) => (
              <div key={i} style={{ ...card, marginBottom: 10 }}>
                <p style={{ margin: 0, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{t}</p>
              </div>
            ))}
          </>
        ) : (
          <div style={card}>
            <h2 style={{ fontSize: 16, margin: 0, color: C.text }}>Nothing written in yet</h2>
            <p style={note}>
              The ratings tell you where to look; these tell you what happened.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

// The event comes first: with several running the feature, the screen asks which.
export default forEvent(FeedbackSummary, 'feedback', 'Feedback', 'dark')
