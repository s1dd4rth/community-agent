import { useState, useEffect, useCallback, useRef } from 'react'
import { forEvent, withEvent } from '../lib/events.jsx'
import { useTokenField } from '../lib/useTokenField.js'

// The operations screen. Read standing up, usually while somebody is asking you
// a question, and acted on within a minute.
//
// Converted from the hand-written page rather than from the event site's
// version: that one was built against a different API, and this one was already
// written against the shape /api/ops actually returns. Everything below that
// reads like an opinion is one the page arrived with.
//
// IT LEADS WITH THE DENOMINATOR, NOT THE PERCENTAGE. Every number here is a
// fraction of a population, and the population is the part that goes wrong. Its
// predecessor divided every scan by "all registered" — including several hundred
// people whose teams never made the field — so a dinner service that had fed
// everyone entitled to it read 41%, and check-in at capacity read 51%. Numbers
// wrong in the reassuring direction are worse than no numbers: nobody opens
// another desk when the board says half the room is still outside, and nobody
// stands down when it says so either. So each row shows collected OF eligible,
// in words, and the percentage is the smallest thing in the row.
//
// IT SEPARATES "CAN COLLECT NOW" FROM "BEHIND A GATE". Both look like
// outstanding work and they need opposite responses: waiting means open another
// desk, gated means those people have not checked in yet and no amount of desk
// will help. Conflating them sends volunteers to the wrong queue.
//
// IT SHOWS PROBLEMS WITHOUT BEING ASKED. Refusals after a closure and silent
// stations are not on a second tab, because a thing you have to go and look for
// during a busy hour is a thing nobody looks at.
//
// NOTHING HERE IS DESTRUCTIVE. It is a window. Every action lives in the tool
// that owns it, so this can be left open on a spare laptop where anybody can
// see it without anybody being able to break something.
//
// Deliberately plain elements rather than the design system, like the scanner:
// this is read across a room, and it has to stay legible in a dark hall and in
// bright sun without either being a special case.

const KEY = 'ops_token'
const REFRESH_MS = 20000

const C = {
  bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', text: '#f5f7fa', dim: '#9aa0a6',
  blue: '#4c8dff', ok: '#2ea24a', warn: '#d98218', bad: '#d13c34',
}

const card = (accent) => ({
  background: C.card,
  border: `1px solid ${accent || C.line}`,
  borderRadius: 12,
  padding: 16,
  marginBottom: 14,
})

const pill = (bg, fg) => ({
  display: 'inline-block', padding: '3px 10px', borderRadius: 999,
  fontSize: 12.5, fontWeight: 700, background: bg, color: fg, whiteSpace: 'nowrap',
})

function ageText(at) {
  if (!at) return ''
  const secs = Math.round((Date.now() - at) / 1000)
  if (secs < 30) return 'just now'
  if (secs < 90) return 'a minute ago'
  return `${Math.round(secs / 60)} minutes ago`
}

function Ops({ event }) {
  const [token, setToken] = useState(() => sessionStorage.getItem(KEY) || '')
  const tok = useTokenField()
  const [authError, setAuthError] = useState(null)
  const [data, setData] = useState(null)
  const [stale, setStale] = useState(null)
  const [at, setAt] = useState(null)
  // Re-render once a minute so "updated 3 minutes ago" does not sit there
  // saying "just now" for an hour on a laptop nobody has touched.
  const [, tick] = useState(0)
  const lastGood = useRef(null)

  const load = useCallback(async (tk) => {
    try {
      const r = await fetch(withEvent('/api/ops', event), { headers: { Authorization: `Bearer ${tk}` } })
      if (r.status === 401) {
        sessionStorage.removeItem(KEY)
        setToken('')
        setAuthError('That token was not accepted.')
        return
      }
      const d = await r.json()
      if (!d.ok) throw new Error(d.error || 'failed')
      lastGood.current = d
      setData(d)
      setStale(null)
      setAt(Date.now())
    } catch (err) {
      // A dashboard that blanks on a dropped request is a dashboard people stop
      // trusting. Keep the last good picture, say plainly how old it is, and let
      // the reader decide whether it is still worth acting on.
      if (lastGood.current) setStale(String(err.message || err))
      else setAuthError('Could not load. Check the connection and try again.')
    }
  }, [event])

  useEffect(() => {
    if (!token) return undefined
    load(token)
    const poll = setInterval(() => load(token), REFRESH_MS)
    const clock = setInterval(() => tick((n) => n + 1), 30000)
    return () => { clearInterval(poll); clearInterval(clock) }
  }, [token, load])

  if (!token) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 24 }}>
        <div style={{ maxWidth: 420, margin: '10vh auto' }}>
          <h1 style={{ fontSize: 22, margin: '0 0 4px', color: C.text }}>Ops</h1>
          <p style={{ color: C.dim, fontSize: 13.5, margin: '0 0 18px' }}>
            The floor, as it stands. Read-only — every action lives in the tool that owns it.
          </p>
          {authError && (
            <p style={{ ...pill('#3a1d1b', '#ff9d95'), display: 'block', marginBottom: 12 }}>{authError}</p>
          )}
          <input
            ref={tok.ref}
            type="password"
            value={tok.value}
            onChange={(e) => tok.setValue(e.target.value)}
            placeholder="Admin token"
            aria-label="Admin token"
            style={{
              width: '100%', padding: '13px 14px', borderRadius: 10,
              border: `1px solid ${C.line}`, background: C.card, color: C.text,
              fontSize: 16, marginBottom: 10,
            }}
          />
          {/* Never disabled on an empty controlled value: a password manager
              fills the DOM without firing onChange, so the box looks full while
              React thinks it is empty. An empty submit SAYS it is empty. */}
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
            Show me the floor
          </button>
        </div>
      </div>
    )
  }

  const d = data || lastGood.current
  if (!d) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.dim, padding: 24 }}>
        <div style={{ maxWidth: 900, margin: '0 auto' }}>Loading…</div>
      </div>
    )
  }

  const note = { color: C.dim, fontSize: 13, margin: '8px 0 0', lineHeight: 1.5 }
  const row = {
    display: 'flex', justifyContent: 'space-between', gap: 12,
    padding: '7px 0', borderTop: `1px solid ${C.line}`,
  }

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text, paddingBottom: 40 }}>
      <div style={{ maxWidth: 900, margin: '0 auto', padding: '18px 16px' }}>
        <h1 style={{ fontSize: 22, margin: '0 0 2px', color: C.text }}>Ops</h1>
        <p style={{ color: stale ? C.warn : C.dim, fontSize: 13, margin: '0 0 18px' }}>
          {stale
            ? `Not updating — showing the picture from ${ageText(at)}.`
            : `Updated ${ageText(at)}. Refreshes itself.`}
        </p>

        <div style={card()}>
          <div style={{ fontSize: 30, fontWeight: 700 }}>
            {d.arrived ?? '—'}{' '}
            <span style={{ fontSize: 16, fontWeight: 400, color: C.dim }}>
              of {d.attending} attending
            </span>
          </div>
          <p style={note}>
            Checked in. The denominator is people on live, validated teams — not everyone
            who ever registered.
          </p>
        </div>

        {/* Only ever shown when non-zero. An empty "problems" panel that is
            always there teaches people to skip the place problems appear. */}
        {d.refusedAfterClosing?.length > 0 && (
          <div style={card(C.bad)}>
            <h2 style={{ fontSize: 16, margin: 0, color: C.text }}>
              {d.refusedAfterClosing.length} refused after being closed
            </h2>
            <p style={note}>
              Somebody we retired has turned up and been turned away at a desk. This is the
              only evidence a closure was wrong. Each one is a person standing in front of
              a volunteer.
            </p>
            {d.refusedAfterClosing.slice(0, 12).map((r, i) => (
              <div key={`${r.participant_code}-${i}`} style={row}>
                <span>{r.name || r.participant_code}{r.team_code ? ` · ${r.team_code}` : ''}</span>
                <span style={{ color: C.dim, fontSize: 13 }}>
                  {r.kind} · {r.station || 'unknown desk'}
                </span>
              </div>
            ))}
            {d.refusedAfterClosing.length > 12 && (
              <p style={note}>…and {d.refusedAfterClosing.length - 12} more.</p>
            )}
          </div>
        )}

        {d.silentStations?.length > 0 && (
          <div style={card(C.warn)}>
            <h2 style={{ fontSize: 16, margin: 0, color: C.text }}>
              {d.silentStations.length} station{d.silentStations.length > 1 ? 's have' : ' has'} gone quiet
            </h2>
            <p style={note}>
              No scan for a while. Usually a flat battery or a volunteer who has stepped
              away — twenty minutes if you notice, an hour if you do not.
            </p>
            <div style={row}><span>{d.silentStations.join(', ')}</span></div>
          </div>
        )}

        <div style={card()}>
          <h2 style={{ fontSize: 16, margin: '0 0 10px', color: C.text }}>Collected</h2>
          {(d.summary || []).length === 0 && <p style={note}>Nothing configured.</p>}
          {(d.summary || []).map((k) => (
            <div key={k.id} style={{ ...row, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 150, flex: '1 1 150px' }}>{k.label || k.id}</div>
              <div style={{ minWidth: 130 }}>
                <b style={{ fontSize: 18 }}>{k.collected}</b>{' '}
                <span style={{ color: C.dim }}>of {k.eligible}</span>
                <div style={{ color: C.dim, fontSize: 12 }}>{k.pct}% of those eligible</div>
              </div>
              <div style={{ flex: '1 1 120px', minWidth: 100 }}>
                <div style={{ height: 8, borderRadius: 999, background: C.line, overflow: 'hidden' }}>
                  <div style={{ width: `${Math.min(100, k.pct)}%`, height: '100%', background: C.blue }} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {k.waiting > 0
                  ? <span style={pill('#12301f', '#7ee2a0')}>{k.waiting} can collect now</span>
                  : <span style={pill('#20242c', C.dim)}>none waiting</span>}
                {k.gated > 0 && <span style={pill('#2c2417', '#f0c078')}>{k.gated} not checked in</span>}
              </div>
            </div>
          ))}
          <p style={note}>
            Each row is measured against the people entitled to that thing, which is a
            different number for each row.
          </p>
        </div>

        {d.orphans?.length > 0 && (
          <div style={card()}>
            <h2 style={{ fontSize: 16, margin: 0, color: C.text }}>
              {d.orphans.length} collected without a check-in on record
            </h2>
            <p style={note}>
              The scanner refuses this, so these came from a desk that was offline and has
              not finished uploading. Information, not alarm — it settles itself.
            </p>
          </div>
        )}

        {/* `> 0` on both sides, not truthiness. With presence {inside: 0,
            outside: 0} the expression `(a || b)` evaluates to the NUMBER 0, and
            `x && 0` is 0 — which React renders as a stray "0" on the page.
            It shipped to this screenshot and was caught by looking at it. */}
        {d.presence && (d.presence.inside > 0 || d.presence.outside > 0) && (
          <div style={card()}>
            <h2 style={{ fontSize: 16, margin: '0 0 6px', color: C.text }}>In the building</h2>
            <div style={row}><span>Inside now</span><b>{d.presence.inside}</b></div>
            <div style={row}><span>Signed out</span><span>{d.presence.outside}</span></div>
            <p style={note}>
              By the gate log, which counts doors rather than badges — it will not agree
              with check-in, and is not meant to.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

// The event comes first: with several running the feature, the screen asks which.
export default forEvent(Ops, 'scanKinds', 'Ops', 'dark')
