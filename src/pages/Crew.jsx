import { useState, useEffect, useRef, useCallback } from 'react'
import { useQrCamera } from '../lib/useQrCamera.js'
import { modeBand } from '../lib/crewMode.js'
import { setScope, enqueue, pending, pendingCount, acknowledge, outcome, leaves } from '../lib/crewQueue.js'
import { overrunning } from '../../lib/day.js'

// The hall crew's screen, opened from a crew link (/crew?t=<id>.<sig>).
//
// A hall manager sees the session in progress, big Start and End buttons, and a fallback scan of
// an attendee's pass whose phone cannot scan the hall poster. The mode (IN or OUT) is a
// full-width coloured band with the word at 48px, and it is IN every time the screen opens: it is
// never remembered, because a screen left on OUT is how one session logged 2 check-ins and 259
// check-outs. If the mode looks wrong for the moment (OUT before the talk has started) the screen
// says so in words before anything is recorded. The server says it too, in its reply.
//
// The control role sees the halls that need a look, refreshed every 30 seconds, and (when the event
// has missed-scan reports on) the open reports: the talk, the hall, in or out and the attendee's
// note, never a name. Each report is accepted or declined on its own; there is no "accept all".

const C = { bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', text: '#f5f7fa', dim: '#9aa0a6', ok: '#1e8e3e', warn: '#b06000', bad: '#a50e0e', blue: '#4285f4' }
const TOKEN_KEY = 'ca_crew_token'
const REFRESH_MS = 15_000
const RETRY_MS = 30_000
const CONTROL_MS = 30_000
const MIN = 60_000

const bigButton = { display: 'block', width: '100%', padding: '18px 16px', fontSize: 20, fontWeight: 700, color: '#fff', background: C.blue, border: 0, borderRadius: 12, cursor: 'pointer' }

function readToken() {
  try {
    const t = new URLSearchParams(window.location.search).get('t')
    if (t) { localStorage.setItem(TOKEN_KEY, t); return t }
    return localStorage.getItem(TOKEN_KEY)
  } catch { return null }
}

const clock = (ms, tz) => new Date(ms).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz })
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`)

function Shell({ children }) {
  return <div style={{ minHeight: '100vh', background: C.bg, color: C.text, fontFamily: 'system-ui, sans-serif', padding: 16, maxWidth: 560, margin: '0 auto' }}>{children}</div>
}

export default function Crew() {
  const token = useRef(readToken()).current
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(null)
  const [check, setCheck] = useState(null)
  const [missed, setMissed] = useState(null)
  const [deciding, setDeciding] = useState(null)
  const [missedNote, setMissedNote] = useState('')
  const [mode, setMode] = useState('in')
  const [camera, setCamera] = useState(false)
  const [last, setLast] = useState(null)
  const [now, setNow] = useState(Date.now())
  const [waiting, setWaiting] = useState(0)
  const [pressError, setPressError] = useState(false)
  const sending = useRef(false)
  const lastCode = useRef({ code: '', at: 0 })

  const api = useCallback(async (path, body) => {
    // A stalled request on venue wifi must not hold the queue: abort after 10 seconds, which lands in the callers' retry path.
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 10_000)
    try {
    const res = await fetch(path, { signal: ctl.signal, method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const json = await res.json().catch(() => ({}))
    return { status: res.status, json }
    } finally { clearTimeout(timer) }
  }, [token])

  const load = useCallback(async () => {
    try {
      const { status, json } = await api('/api/crew')
      if (status === 200) { setData(json); setFailed(null) } else if (status === 401 || status === 404) setFailed(status)
      if (status === 200 && json.role === 'control') {
        const c = await api('/api/crew/check')
        if (c.status === 200) setCheck(c.json)
        const m = await api('/api/crew/missed')
        setMissed(m.status === 200 ? m.json : null)
      }
    } catch { /* offline: keep the last screen */ }
  }, [api])

  const role = data?.role
  useEffect(() => {
    if (!token) return undefined
    load()
    const t = setInterval(() => { setNow(Date.now()); load() }, role === 'control' ? CONTROL_MS : REFRESH_MS)
    return () => clearInterval(t)
  }, [token, role, load])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(t) }, [])

  const press = async (session, action) => {
    setPressError(false)
    try {
      const { status } = await api('/api/crew/live', { session, action })
      if (status === 200) load()
      else setPressError(true)
    } catch { setPressError(true) }
  }

  const decideMissed = async (id, decision) => {
    setDeciding(id)
    setMissedNote('')
    try {
      const { status, json } = await api('/api/crew/missed', { id, decision })
      if (status === 200) setMissed({ ok: true, open: json.open, reported: json.reported, reports: json.reports })
      else setMissedNote(status === 409 && json?.error === 'no_session' ? 'This talk is no longer on the agenda; decline it.' : 'Not saved. Try again.')
    } catch { setMissedNote('Not saved. Try again.') } finally { setDeciding(null) }
  }

  // Sends every queued scan, oldest first, each with its own id; one that cannot be sent stays queued.
  const flush = useCallback(async () => {
    if (sending.current) return
    sending.current = true
    try {
      let failed = false
      let passes = 0
      do {
        passes += 1
        for (const item of pending()) {
          let status
          let json = {}
          try { ({ status, json } = await api('/api/crew/scan', item)) } catch { failed = true; break }
          const o = outcome(status, json.error)
          if (o === 'revoked') { setLast({ ok: false, text: 'This link has been revoked. Ask the organisers for a new one.' }); failed = true; break }
          if (o === 'off') { setLast({ ok: false, text: 'Scanning is switched off for this event; scans are kept.' }); failed = true; break }
          if (o === 'retry') { setLast({ ok: false, text: status >= 500 ? 'Server error, try again' : 'Not sent yet, it will retry.' }); failed = true; break }
          if (leaves(o)) acknowledge(item.id)
          if (o === 'done') {
            setLast({ ok: true, warning: json.warning, action: item.action, name: json.name })
            load()
          } else {
            setLast({ ok: false, text: o === 'forbidden' ? "This link can't scan." : json.error === 'pass_not_found' ? 'This pass is for another event.' : 'That is not a pass. Try again.' })
          }
        }
        // A scan tapped while this loop was sending is picked up now, not at the next tick.
      } while (!failed && pendingCount() > 0 && passes < 2) // one pass, plus one rerun for a scan tapped meanwhile
    } finally {
      sending.current = false
      setWaiting(pendingCount())
    }
  }, [api, load])

  useEffect(() => {
    if (!token) return undefined
    setScope(token.split('.')[0])
    setWaiting(pendingCount())
    flush()
    const t = setInterval(flush, RETRY_MS)
    window.addEventListener('online', flush)
    return () => { clearInterval(t); window.removeEventListener('online', flush) }
  }, [token, flush])

  const onCode = useCallback((raw) => {
    const prev = lastCode.current
    const dedupe = `${raw}|${mode}`
    if (dedupe === prev.code && Date.now() - prev.at < 4000) return
    lastCode.current = { code: dedupe, at: Date.now() }
    // Written to this phone first; the same id goes out until the server answers for it.
    enqueue({ id: newId(), pass: raw, action: mode, at: Date.now() })
    setWaiting(pendingCount())
    flush()
  }, [mode, flush])
  const { videoRef, canvasRef, error } = useQrCamera(camera, onCode)

  if (!token) return <Shell><p>Open this from the link you were sent.</p></Shell>
  if (failed) return <Shell><p>This link is not working. It may have been replaced. Ask the organisers for a new one.</p></Shell>
  if (!data) return <Shell><p style={{ color: C.dim }}>Loading…</p></Shell>
  const tz = data.event.timezone

  if (data.role === 'control') {
    const rows = check?.halls || []
    return (
      <Shell>
        <h1 style={{ fontSize: 22, color: C.text }}>{data.event.title}: halls to check</h1>
        {data.scansOn === false && <p role="status" style={{ color: C.dim }}>Talk check-in is off for this event.</p>}
        {data.scansOn !== false && rows.length === 0 && <p style={{ color: C.dim }}>Every hall is on track.</p>}
        {rows.map((r) => (
          <div key={r.hall.key} style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: 14, marginBottom: 10 }}>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{r.hall.name}</div>
            <div>{r.session.title}</div>
            <div style={{ color: C.warn, fontWeight: 600 }}>
              {r.reason === 'not-started' && `Not started: ${r.minutes} minutes late`}
              {r.reason === 'overrunning' && `Running ${r.minutes} minutes over`}
              {r.reason === 'not-ended' && 'The next talk has started, this one was never ended'}
            </div>
          </div>
        ))}
        {missed && (
          <section aria-label="Missed scans" style={{ marginTop: 20 }}>
            <h2 style={{ fontSize: 18, color: C.text }}>Missed scans: {missed.open} open of {missed.reported} reported</h2>
            {missed.reports.length === 0 && <p style={{ color: C.dim }}>Nothing waiting.</p>}
            {missedNote && <p role="alert" style={{ color: '#f28b82', fontWeight: 700 }}>{missedNote}</p>}
            {missed.reports.map((r) => (
              <div key={r.id} style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: 14, marginBottom: 10 }}>
                <div style={{ fontWeight: 700 }}>{r.title}{r.hall ? ` · ${r.hall}` : ''}</div>
                <div style={{ color: C.dim }}>{r.action === 'out' ? 'Leaving' : 'Coming in'} · reported {clock(r.reported_at, tz)}</div>
                {r.note && <p style={{ margin: '6px 0' }}>{r.note}</p>}
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button disabled={deciding === r.id} onClick={() => decideMissed(r.id, 'accepted')} style={{ flex: 1, padding: '12px 0', fontSize: 16, fontWeight: 700, color: '#fff', background: C.ok, border: 0, borderRadius: 10, cursor: 'pointer' }}>Accept</button>
                  <button disabled={deciding === r.id} onClick={() => decideMissed(r.id, 'declined')} style={{ flex: 1, padding: '12px 0', fontSize: 16, fontWeight: 700, color: C.text, background: 'transparent', border: `1px solid ${C.line}`, borderRadius: 10, cursor: 'pointer' }}>Decline</button>
                </div>
              </div>
            ))}
          </section>
        )}
        <p style={{ color: C.dim, fontSize: 13 }}>Refreshes every 30 seconds.</p>
      </Shell>
    )
  }

  const session = data.sessions.find((s) => s.key === data.current)
  const live = session ? data.live[session.key] : null
  const started = Boolean(live?.started_at)
  const ended = Boolean(live?.ended_at)
  const count = session ? data.counts[session.key] : null
  const over = session && data.scansOn !== false && overrunning(session, live, now)
  const band = modeBand(mode)
  const earlyOut = mode === 'out' && session && !started

  return (
    <Shell>
      <h1 style={{ fontSize: 22, marginBottom: 4, color: C.text }}>{data.label || data.event.title}</h1>
      {!session && <p style={{ color: C.dim }}>No sessions in this hall.</p>}
      {session && (
        <>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{session.title}</div>
          <div style={{ color: C.dim, marginBottom: 12 }}>
            {clock(session.starts_at, tz)} to {clock(session.ends_at, tz)}
            {started && !ended && ` · started ${clock(live.started_at, tz)}`}
            {ended && ` · ended ${clock(live.ended_at, tz)}`}
            {!started && !ended && now > session.starts_at + 5 * MIN && ' · not started'}
          </div>
          {over && (
            <div role="alert" style={{ background: C.warn, borderRadius: 12, padding: 14, marginBottom: 12, fontWeight: 700 }}>
              Running {Math.round((now - session.ends_at) / MIN)} minutes over. End it?
              <button onClick={() => press(session.key, 'end')} style={{ ...bigButton, background: C.bad, marginTop: 8 }}>End now</button>
            </div>
          )}
          {data.scansOn === false && <p role="status" style={{ color: C.dim }}>Talk check-in is off for this event.</p>}
          {data.scansOn !== false && (
            <>
            <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
              <button onClick={() => press(session.key, 'start')} disabled={started && !ended} style={{ ...bigButton, background: C.ok, opacity: started && !ended ? 0.4 : 1 }}>Start</button>
              <button onClick={() => press(session.key, 'end')} disabled={!started || ended} style={{ ...bigButton, background: C.bad, opacity: !started || ended ? 0.4 : 1 }}>End</button>
            </div>
            {count && <div style={{ color: C.dim, marginBottom: 12 }}>In {count.in} of {count.registered} registered · out {count.out}</div>}
            <div aria-live="polite" style={{ background: band.colour, borderRadius: 12, padding: '14px 0', textAlign: 'center', fontSize: 48, fontWeight: 800, letterSpacing: 2 }}>{band.label}</div>
            <div style={{ display: 'flex', gap: 10, margin: '10px 0' }}>
              <button onClick={() => setMode('in')} style={{ ...bigButton, background: mode === 'in' ? modeBand('in').colour : C.card }}>IN</button>
              <button onClick={() => setMode('out')} style={{ ...bigButton, background: mode === 'out' ? modeBand('out').colour : C.card }}>OUT</button>
            </div>
            {earlyOut && <p role="alert" style={{ color: '#ffb74d', fontWeight: 700 }}>This talk has not started. Did you mean IN?</p>}
            {!camera && <button onClick={() => setCamera(true)} style={bigButton}>Scan a pass</button>}
            {camera && !error && (
              <div>
                <video ref={videoRef} muted playsInline style={{ width: '100%', borderRadius: 12 }} />
                <canvas ref={canvasRef} style={{ display: 'none' }} />
                <button onClick={() => setCamera(false)} style={{ ...bigButton, background: C.card, marginTop: 8 }}>Close camera</button>
              </div>
            )}
            {error && <p style={{ color: C.dim }}>The camera is not available here.</p>}
            </>
          )}
          {waiting > 0 && <p role="status" style={{ color: '#ffb74d', fontWeight: 600 }}>{waiting} waiting to send</p>}
          {pressError && <p role="alert" style={{ color: '#f28b82', fontWeight: 700 }}>Not saved. Try again.</p>}
          {last && (
            <p role="status" style={{ fontWeight: 600, color: last.ok ? (last.warning ? '#ffb74d' : '#81c995') : '#f28b82' }}>
              {last.ok ? `${last.action.toUpperCase()} · ${last.name || 'recorded'}` : last.text}{last.warning ? ` ${last.warning}` : ''}
            </p>
          )}
        </>
      )}
    </Shell>
  )
}
