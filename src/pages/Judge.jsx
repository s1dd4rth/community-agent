import { useState, useEffect, useCallback } from 'react'
import { forEvent, withEvent } from '../lib/events.jsx'
import { useTokenField } from '../lib/useTokenField.js'

// The scorecard, filled in standing up at a team's table with the team
// watching, in about four minutes, on a phone.
//
// ANCHORS, NOT NUMBERS. A 1–5 scale with nothing attached means five judges
// using five different scales, and the whole point of normalisation is that it
// cannot fix disagreement about what a 3 IS. The rubric carries wording for the
// weakest, middling and strongest answer, and this screen puts it on the
// screen next to the buttons rather than in a briefing nobody re-reads at 2pm.
//
// NO WEIGHTS ON SCREEN. They are in the config and the server does the
// arithmetic. A judge who can see that one dimension is worth 30% starts
// scoring the total instead of the question, which is the one thing a rubric
// exists to prevent.
//
// ONE TEAM AT A TIME. The obvious design is a list of every team with the
// scores inline. At an expo that produces cards filled in for the wrong table,
// because the judge is looking at a screen rather than the room. Type the code
// from the table card, score, submit, move.
//
// IT NEVER SAYS SAVED WITHOUT THE SERVER SAYING SO, and a refusal explains
// itself in words a judge can act on — a withdrawn team is not a failure to
// retry, it is a table to walk past.
//
// Plain elements, like the scanner: read at arm's length in a bright hall.

const KEY = 'judge_token'

const C = {
  bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', text: '#f5f7fa', dim: '#9aa0a6',
  blue: '#4c8dff', ok: '#2ea24a', bad: '#d13c34', amber: '#d98218',
}

const btn = (extra = {}) => ({
  padding: '14px 18px', fontSize: 16, fontWeight: 600, borderRadius: 10,
  border: 'none', cursor: 'pointer', color: '#fff', ...extra,
})

/** weakest / middling / strongest, however many anchors the config gives. */
function anchorFor(dimension, n) {
  const keys = Object.keys(dimension.anchors || {}).map(Number).sort((a, b) => a - b)
  if (!keys.length) return null
  const exact = dimension.anchors[n] ?? dimension.anchors[String(n)]
  if (exact) return exact
  // Fall back to the nearest anchor below, so a 4 on a 1/3/5 rubric reads the
  // 3's wording rather than nothing at all.
  const below = keys.filter((k) => k <= n).pop()
  return below ? dimension.anchors[below] ?? dimension.anchors[String(below)] : null
}

function Judge({ event }) {
  const [token, setToken] = useState(() => sessionStorage.getItem(KEY) || '')
  const tok = useTokenField()
  const [authError, setAuthError] = useState(null)
  const [me, setMe] = useState(null)

  const [team, setTeam] = useState('')
  const [values, setValues] = useState({})
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [saved, setSaved] = useState(null)

  const load = useCallback(async (tk) => {
    try {
      const r = await fetch(withEvent('/api/judge', event), { headers: { Authorization: `Bearer ${tk}` } })
      if (r.status === 401) {
        sessionStorage.removeItem(KEY)
        setToken('')
        setAuthError('That code was not accepted. Check it with an organiser.')
        return
      }
      const d = await r.json()
      if (!d.ok) throw new Error(d.error || 'failed')
      setMe(d)
    } catch {
      setAuthError('Could not load. Check the connection and try again.')
    }
  }, [event])

  useEffect(() => { if (token) load(token) }, [token, load])

  const dimensions = me?.rubric?.dimensions || []
  const complete = dimensions.length > 0 && dimensions.every((d) => values[d.id])

  const submit = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/judge', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ event: event || undefined, team_code: team.trim().toUpperCase(), values, notes: notes.trim() || null }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok || !d.ok) {
        setBusy(false)
        // The server writes these: it is the only side that knows WHICH
        // refusal happened, and "failed" tells a judge nothing to do.
        setError(d.message || d.error || 'That did not save. Try again.')
        return
      }
      setSaved(team.trim().toUpperCase())
      setBusy(false)
      setTeam('')
      setValues({})
      setNotes('')
      load(token)
    } catch {
      setBusy(false)
      setError('That did not save — you may have lost signal. Your scores are still here.')
    }
  }, [team, values, notes, token, load, event])

  if (!token) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 24 }}>
        <div style={{ maxWidth: 420, margin: '10vh auto' }}>
          <h1 style={{ fontSize: 22, margin: '0 0 4px', color: C.text }}>Judging</h1>
          <p style={{ color: C.dim, fontSize: 13.5, margin: '0 0 18px' }}>
            Your own code, from the organisers. It scores for you and nobody else.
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
            placeholder="Judge code"
            aria-label="Judge code"
            style={{
              width: '100%', padding: '13px 14px', borderRadius: 10, border: `1px solid ${C.line}`,
              background: C.card, color: C.text, fontSize: 16, marginBottom: 10, boxSizing: 'border-box',
            }}
          />
          <button
            type="button"
            onClick={() => {
              const v = tok.read()
              if (!v) { setAuthError('Enter your code first.'); return }
              sessionStorage.setItem(KEY, v)
              setAuthError(null)
              setToken(v)
            }}
            style={btn({ width: '100%', background: C.blue })}
          >
            Start judging
          </button>
        </div>
      </div>
    )
  }

  if (!me) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.dim, padding: 24 }}>
        <div style={{ maxWidth: 640, margin: '0 auto' }}>Loading…</div>
      </div>
    )
  }

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text, paddingBottom: 40 }}>
      <div style={{ maxWidth: 640, margin: '0 auto', padding: '18px 16px' }}>
        <h1 style={{ fontSize: 22, margin: '0 0 2px', color: C.text }}>Judging</h1>
        <p style={{ color: C.dim, fontSize: 13.5, margin: '0 0 18px' }}>
          {me.judge.name}{me.judge.panel ? ` · ${me.judge.panel}` : ''} ·{' '}
          {me.cards.length} {me.cards.length === 1 ? 'card' : 'cards'} in
        </p>

        {saved && (
          <p style={{
            background: '#12301f', color: '#7ee2a0', padding: '10px 12px',
            borderRadius: 8, marginBottom: 16, lineHeight: 1.5,
          }}>
            {saved} saved. Scoring it again replaces your card, not anyone else's.
          </p>
        )}

        <div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: 16, marginBottom: 14 }}>
          <label htmlFor="team" style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
            Team code
          </label>
          <p id="team-hint" style={{ color: C.dim, fontSize: 13, margin: '0 0 8px' }}>
            From the card on their table, so you score the table you are standing at.
          </p>
          <input
            id="team"
            aria-describedby="team-hint"
            value={team}
            onChange={(e) => { setTeam(e.target.value.toUpperCase()); setSaved(null) }}
            placeholder="TEAM-001"
            autoCapitalize="characters"
            autoCorrect="off"
            autoComplete="off"
            spellCheck="false"
            style={{
              width: '100%', padding: 13, fontSize: 19, letterSpacing: '0.08em',
              borderRadius: 10, border: `1px solid ${C.line}`,
              background: C.bg, color: C.text, boxSizing: 'border-box',
            }}
          />
        </div>

        {dimensions.map((d) => (
          <div key={d.id} style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: 16, marginBottom: 12 }}>
            {/* No weight shown. A judge who can see the weights scores the
                total instead of the question. */}
            <div style={{ fontWeight: 600, marginBottom: 10 }}>{d.label}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {[1, 2, 3, 4, 5].map((n) => {
                const on = values[d.id] === n
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${d.label}: ${n} out of 5`}
                    onClick={() => setValues((v) => ({ ...v, [d.id]: v[d.id] === n ? undefined : n }))}
                    style={{
                      flex: 1, padding: '13px 0', fontSize: 17, fontWeight: 700,
                      borderRadius: 10, cursor: 'pointer',
                      border: `1px solid ${on ? C.blue : C.line}`,
                      background: on ? C.blue : C.bg,
                      color: on ? '#fff' : C.text,
                    }}
                  >
                    {n}
                  </button>
                )
              })}
            </div>
            {/* The wording for the score in hand, on screen, at the moment of
                choosing it. A rubric in a briefing pack is a rubric nobody
                re-reads by the fourth table. */}
            {values[d.id] && anchorFor(d, values[d.id]) && (
              <p style={{ color: C.dim, fontSize: 13.5, margin: '10px 0 0', lineHeight: 1.5 }}>
                {anchorFor(d, values[d.id])}
              </p>
            )}
          </div>
        ))}

        <div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: 16, marginBottom: 14 }}>
          <label htmlFor="notes" style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
            Anything worth saying <span style={{ fontWeight: 400, color: C.dim }}>— optional</span>
          </label>
          <p id="notes-hint" style={{ color: C.dim, fontSize: 13, margin: '0 0 8px', lineHeight: 1.5 }}>
            This is what a team can actually use. The numbers decide the result; the sentence
            is the only part they learn anything from.
          </p>
          <textarea
            id="notes"
            aria-describedby="notes-hint"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            style={{
              width: '100%', padding: 12, fontSize: 16, borderRadius: 10,
              border: `1px solid ${C.line}`, background: C.bg, color: C.text,
              fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box',
            }}
          />
        </div>

        {error && (
          <p role="alert" style={{
            background: '#3a1d1b', color: '#ff9d95', padding: '10px 12px',
            borderRadius: 8, marginBottom: 12, lineHeight: 1.55,
          }}>
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={submit}
          disabled={busy}
          style={btn({
            width: '100%', background: complete && team.trim() ? C.blue : '#3a4150',
            opacity: busy ? 0.7 : 1, fontSize: 16.5, padding: '15px 18px',
          })}
        >
          {busy ? 'Saving…' : 'Submit card'}
        </button>
        {/* Says what is missing rather than going grey and silent. A disabled
            button on a phone is indistinguishable from a broken page. */}
        <p aria-live="polite" style={{ textAlign: 'center', color: C.dim, fontSize: 13.5, margin: '9px 0 0' }}>
          {!team.trim()
            ? 'Enter the team code from their table.'
            : !complete
              ? `${dimensions.filter((d) => !values[d.id]).length} still to score.`
              : 'Ready.'}
        </p>

        {me.cards.length > 0 && (
          <div style={{ marginTop: 26 }}>
            <h2 style={{ fontSize: 15, color: C.dim, fontWeight: 600, margin: '0 0 8px' }}>
              Yours so far
            </h2>
            {me.cards.map((c) => (
              <div key={c.code} style={{
                display: 'flex', justifyContent: 'space-between', gap: 12,
                padding: '9px 0', borderTop: `1px solid ${C.line}`, fontSize: 14,
              }}>
                <span>{c.name}</span>
                <span style={{ color: C.dim }}>{c.code}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// The event comes first: with several running the feature, the screen asks which.
export default forEvent(Judge, 'judging', 'Judging', 'dark')
