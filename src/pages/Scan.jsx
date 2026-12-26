import { useState, useEffect, useRef, useCallback } from 'react'
import { forEvent, withEvent } from '../lib/events.jsx'
import { useTokenField } from '../lib/useTokenField.js'
import {
  getQueue, enqueue, resolveQueue, newScanId,
  getRoster, setRoster, getSeen, seenKey, markSeen, toneFor,
} from '../lib/scanQueue.js'

// Badge scanner for check-in, meals and swag.
//
// Built as plain elements with inline styles rather than the design system:
// this is used one-handed, at arm's length, in a queue, often in bright light —
// so it needs very large tap targets and a full-bleed result colour a volunteer
// can read without focusing. It is also the one screen that must work offline,
// so it avoids anything that fetches at render time.

const TOKEN_KEY = 'ba_station_token'
const KIND_KEY = 'ba_station_kind'

const C = {
  bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a',
  text: '#f5f7fa', dim: '#9aa0a6',
  ok: '#1e8e3e', bad: '#c5221f', warn: '#e37400', blue: '#4285f4',
}

const btn = (extra = {}) => ({
  padding: '14px 18px', borderRadius: 10, border: 'none',
  fontSize: 16, fontWeight: 600, cursor: 'pointer',
  background: C.card, color: C.text, ...extra,
})

function Scan({ event }) {
  // A dedicated station token (localStorage) OR the signed-in staff session
  // (shared key) — a volunteer who logged in at /admin can scan straight away.
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY) || localStorage.getItem('ba_admin_token') || '')
  const tok = useTokenField()
  const [station, setStation] = useState(null)
  const [kinds, setKinds] = useState([])
  const [kind, setKind] = useState(() => localStorage.getItem(KIND_KEY) || '')
  const [authError, setAuthError] = useState(null)
  // Served by /api/scan/config, which is also what the API rejects with. A
  // second copy in the client is how the counter and the server end up
  // disagreeing about what "duplicate" means, with the volunteer holding the
  // disagreement.
  const [statusText, setStatusText] = useState({})

  const [online, setOnline] = useState(() => navigator.onLine)
  const [pending, setPending] = useState(() => getQueue().length)
  const [result, setResult] = useState(null)
  const [log, setLog] = useState([])
  const [busy, setBusy] = useState(false)

  const [manual, setManual] = useState('')
  const [search, setSearch] = useState('')
  const [hits, setHits] = useState([])
  const [camera, setCamera] = useState(false)
  const [camError, setCamError] = useState(null)

  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const lastScan = useRef({ code: '', at: 0 })

  // ── connectivity ──
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])

  // ── session / station ──
  const loadStation = useCallback(async (tk) => {
    setAuthError(null)
    try {
      const res = await fetch(withEvent('/api/scan/config', event), { headers: { Authorization: `Bearer ${tk}` } })
      if (res.status === 401) {
        setAuthError('That station code isn’t valid.')
        localStorage.removeItem(TOKEN_KEY)
        setToken('')
        return
      }
      const cfg = await res.json()
      setStation(cfg.station || { name: 'Station' })
      setKinds(cfg.kinds || KIND_FALLBACK)
      setStatusText(cfg.statusText || {})
      // Cache the roster so names still show, and repeats are still caught,
      // if the network drops mid-event.
      fetch(withEvent('/api/scan/roster', event), { headers: { Authorization: `Bearer ${tk}` } })
        .then((r) => r.json())
        .then((d) => { if (d.roster) setRoster(d.roster) })
        .catch(() => {})
      localStorage.setItem(TOKEN_KEY, tk)
      setToken(tk)
    } catch {
      // Starting up with no network is fine — a cached roster is enough to work.
      setStation({ name: 'Station (offline)' })
      setKinds(KIND_FALLBACK)
      localStorage.setItem(TOKEN_KEY, tk)
      setToken(tk)
    }
  }, [event])

  useEffect(() => {
    if (token && !station) loadStation(token)
  }, [token, station, loadStation])

  // ── sync ──
  const flush = useCallback(async () => {
    const q = getQueue()
    if (!q.length || !navigator.onLine || !token) return
    setBusy(true)
    try {
      const res = await fetch(withEvent('/api/scan', event), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ scans: q.slice(0, 200) }),
      })
      const data = await res.json()
      if (data.ok && Array.isArray(data.results)) {
        setPending(resolveQueue(data.results).length)
        setLog((l) => [
          ...data.results.filter((r) => r.status !== 'recorded').map((r) => ({ ...r, late: true })),
          ...l,
        ].slice(0, 30))
      }
    } catch {
      /* still offline — leave the queue alone */
    } finally {
      setBusy(false)
    }
  }, [token, event])

  useEffect(() => {
    if (online) flush()
    const t = setInterval(() => { if (navigator.onLine) flush() }, 15000)
    return () => clearInterval(t)
  }, [online, flush])

  // ── recording ──
  const record = useCallback(
    async (code, sig, isManual) => {
      const clean = String(code || '').toUpperCase().trim()
      if (!clean || !kind) return
      const roster = getRoster()
      const who = roster[clean]

      // Immediate local duplicate check so the counter gets an answer even with
      // no network. The server's unique index remains the source of truth.
      if (getSeen()[seenKey(clean, kind)]) {
        setResult({ status: 'duplicate', code: clean, person: who, local: true })
        return
      }

      const scan = {
        client_scan_id: newScanId(),
        code: clean,
        sig: sig || undefined,
        kind,
        manual: !!isManual,
        scanned_at: new Date().toISOString(),
      }
      setPending(enqueue(scan).length)
      markSeen(clean, kind, scan.scanned_at)
      setResult({ status: 'queued', code: clean, person: who })

      if (!navigator.onLine) return
      try {
        const res = await fetch(withEvent('/api/scan', event), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ scans: [scan] }),
        })
        const data = await res.json()
        const r = data?.results?.[0]
        if (r) {
          setPending(resolveQueue(data.results).length)
          setResult({ ...r, person: r.person || who })
          setLog((l) => [{ ...r, person: r.person || who }, ...l].slice(0, 30))
        }
      } catch {
        /* queued; the interval will retry */
      }
    },
    [kind, token, event],
  )

  // ── camera ──
  useEffect(() => {
    if (!camera) {
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
      return
    }
    let raf
    let detector = null
    let jsQR = null
    let cancelled = false

    ;(async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        })
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        if ('BarcodeDetector' in window) {
          detector = new window.BarcodeDetector({ formats: ['qr_code'] })
        } else {
          // Safari has no BarcodeDetector, so fall back to decoding frames in JS.
          jsQR = (await import('jsqr')).default
        }
        tick()
      } catch (e) {
        setCamError('Couldn’t open the camera. Use Enter code instead.')
        setCamera(false)
      }
    })()

    async function tick() {
      if (cancelled) return
      const v = videoRef.current
      if (v && v.readyState === 4) {
        let raw = null
        try {
          if (detector) {
            const codes = await detector.detect(v)
            raw = codes[0]?.rawValue || null
          } else if (jsQR) {
            const c = canvasRef.current
            const ctx = c.getContext('2d', { willReadFrequently: true })
            c.width = v.videoWidth / 2
            c.height = v.videoHeight / 2
            ctx.drawImage(v, 0, 0, c.width, c.height)
            const img = ctx.getImageData(0, 0, c.width, c.height)
            raw = jsQR(img.data, img.width, img.height)?.data || null
          }
        } catch {
          /* transient decode failure — try the next frame */
        }
        if (raw) handleRaw(raw)
      }
      raf = requestAnimationFrame(tick)
    }

    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera, kind, token])

  // Badge QRs hold a URL; accept a bare code too so any QR generator works.
  function handleRaw(raw) {
    let code = raw
    let sig
    try {
      const u = new URL(raw)
      code = u.searchParams.get('c') || raw
      sig = u.searchParams.get('s') || undefined
    } catch {
      /* not a URL — treat as a plain code */
    }
    const now = Date.now()
    // The camera sees the same badge many times a second; ignore repeats.
    if (lastScan.current.code === code && now - lastScan.current.at < 2500) return
    lastScan.current = { code, at: now }
    if (navigator.vibrate) navigator.vibrate(40)
    record(code, sig, false)
  }

  // Deep link from a phone's native camera app: /scan?c=...&s=...
  useEffect(() => {
    if (!token || !kind) return
    const p = new URLSearchParams(window.location.search)
    const c = p.get('c')
    if (c) {
      record(c, p.get('s') || undefined, false)
      window.history.replaceState({}, '', withEvent('/scan', event))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, kind])

  async function runSearch(q) {
    setSearch(q)
    if (q.trim().length < 2) return setHits([])
    if (!navigator.onLine) {
      const roster = getRoster()
      const t = q.toLowerCase()
      setHits(
        Object.entries(roster)
          .filter(([c, v]) => c.toLowerCase().includes(t) || (v.name || '').toLowerCase().includes(t))
          .slice(0, 8)
          .map(([c, v]) => ({ participant_code: c, name: v.name, team_name: v.team })),
      )
      return
    }
    try {
      const res = await fetch(withEvent(`/api/scan/search?q=${encodeURIComponent(q)}`, event), {
        headers: { Authorization: `Bearer ${token}` },
      })
      const data = await res.json()
      setHits(data.results || [])
    } catch {
      setHits([])
    }
  }

  // ── login ──
  if (!token || !station) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 24 }}>
        <div style={{ maxWidth: 420, margin: '10vh auto' }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.08em', color: C.blue }}>
            {/* The event name comes from the station config, which needs a
                token — so there is nothing truthful to print here yet. It used
                to say the name of the event this code was written for, which
                would be wrong on every other event that ran it. */}
            BADGE SCANNER
          </div>
          <h1 style={{ fontSize: 28, margin: '6px 0 6px', color: C.text }}>Scanner</h1>
          <p style={{ color: C.dim, marginBottom: 20 }}>
            Enter the station code you were given. It stays on this device.
          </p>
          {authError && (
            <div style={{ background: C.bad, padding: 12, borderRadius: 8, marginBottom: 12 }}>
              {authError}
            </div>
          )}
          <form onSubmit={(e) => {
            e.preventDefault()
            // Read the field, not just React state — see src/lib/useTokenField.js.
            const t = tok.read()
            if (t) loadStation(t)
          }}>
            <input
              ref={tok.ref}
              value={tok.value}
              onChange={(e) => tok.setValue(e.target.value)}
              placeholder="Station code"
              // A placeholder is not a label. It disappears the moment you type
              // and screen readers treat it inconsistently, so a field with only
              // a placeholder is a field some volunteers cannot identify at all.
              // Labelled this way rather than with a visible label element
              // because the layout is deliberately tight on a phone at a desk.
              aria-label="Station code"
              autoFocus
              style={{
                width: '100%', padding: 16, fontSize: 18, borderRadius: 10,
                border: `1px solid ${C.line}`, background: C.card, color: C.text,
                marginBottom: 12, boxSizing: 'border-box',
              }}
            />
            <button type="submit" style={btn({ background: C.blue, width: '100%' })}>
              Start scanning
            </button>
          </form>
        </div>
      </div>
    )
  }

  const tone = result ? toneFor(result.status) : null
  const toneColor = tone === 'ok' ? C.ok : tone === 'warn' ? C.warn : C.bad

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text, paddingBottom: 40 }}>
      {/* status bar */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        padding: '10px 16px', borderBottom: `1px solid ${C.line}`, fontSize: 13,
      }}>
        <span style={{ color: online ? C.ok : C.warn, fontWeight: 700 }}>
          {online ? '● Online' : '● Offline — scans are saved'}
        </span>
        <span style={{ color: C.dim }}>
          {station?.name} · {pending > 0 ? `${pending} to sync${busy ? '…' : ''}` : 'all synced'}
        </span>
      </div>

      <div style={{ padding: 16, maxWidth: 560, margin: '0 auto' }}>
        {/* what are we scanning for */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ color: C.dim, fontSize: 13, marginBottom: 8 }}>Scanning for</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {kinds.map((k) => (
              <button
                key={k.id}
                onClick={() => { setKind(k.id); localStorage.setItem(KIND_KEY, k.id); setResult(null) }}
                style={btn({
                  background: kind === k.id ? C.blue : C.card,
                  padding: '10px 14px', fontSize: 14,
                })}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>

        {!kind && (
          <div style={{ background: C.card, padding: 16, borderRadius: 10, color: C.dim }}>
            Pick what you’re scanning for to begin.
          </div>
        )}

        {kind && (
          <>
            {/* result — the thing a volunteer actually reads */}
            {result && (
              <div style={{
                background: toneColor, borderRadius: 12, padding: 18, marginBottom: 14,
              }}>
                <div style={{ fontSize: 24, fontWeight: 800 }}>
                  {statusText[result.status] || result.status}
                </div>
                <div style={{ fontSize: 18, marginTop: 4 }}>
                  {result.person?.name || result.code}
                </div>
                {result.person?.team_name && (
                  <div style={{ opacity: 0.85, fontSize: 14 }}>{result.person.team_name}</div>
                )}
                {result.status === 'duplicate' && result.existing && (
                  <div style={{ opacity: 0.9, fontSize: 14, marginTop: 6 }}>
                    Already at {new Date(result.existing.scanned_at).toLocaleTimeString()} · {result.existing.station}
                  </div>
                )}
                {result.status === 'duplicate' && result.local && (
                  <div style={{ opacity: 0.9, fontSize: 14, marginTop: 6 }}>
                    Already scanned on this device
                  </div>
                )}
                {result.status === 'not_overnight' && (
                  <div style={{ opacity: 0.9, fontSize: 14, marginTop: 6 }}>
                    This meal is for teams staying overnight. Their team is down as
                    “{result.plan === 'undecided' ? 'not decided' : result.plan}”.
                    If that is wrong, send them to an organiser — do not serve from here.
                  </div>
                )}
                {result.status === 'missing_prerequisite' && (
                  <div style={{ opacity: 0.9, fontSize: 14, marginTop: 6 }}>
                    They haven’t checked in yet — send them to the check-in desk.
                  </div>
                )}
                {result.status === 'withdrawn' && (
                  <div style={{ opacity: 0.9, fontSize: 14, marginTop: 6 }}>
                    This badge was withdrawn. Don’t serve from here, and don’t argue
                    it — send them to an organiser, who can put them back on in seconds
                    if it’s our mistake.
                  </div>
                )}
                {result.status === 'not_participating' && (
                  <div style={{ opacity: 0.9, fontSize: 14, marginTop: 6 }}>
                    Their team didn’t reach the final 129 — the idea was sent back
                    and never resubmitted, so no place was held. Don’t serve from
                    here. Walk them to the help desk, away from the queue: this is
                    a disappointing thing to hear and it shouldn’t happen at a
                    counter with people waiting behind them.
                  </div>
                )}
                {result.status === 'served_no_consent' && (
                  <div style={{ opacity: 0.9, fontSize: 14, marginTop: 6 }}>
                    Recorded — give them their food. They are under 18 and we have no
                    guardian consent form, so they <strong>cannot stay overnight</strong>.
                    Fetch an organiser now, while a parent can still fill it in.
                  </div>
                )}
                <button
                  onClick={() => setResult(null)}
                  style={btn({ background: 'rgba(0,0,0,.25)', marginTop: 12, padding: '8px 14px', fontSize: 14 })}
                >
                  Next
                </button>
              </div>
            )}

            {/* camera */}
            <div style={{ marginBottom: 12 }}>
              {camera ? (
                <div style={{ position: 'relative' }}>
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    style={{ width: '100%', borderRadius: 12, background: '#000', aspectRatio: '4/3', objectFit: 'cover' }}
                  />
                  <canvas ref={canvasRef} style={{ display: 'none' }} />
                  <button onClick={() => setCamera(false)} style={btn({ width: '100%', marginTop: 8 })}>
                    Stop camera
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => { setCamError(null); setCamera(true) }}
                  style={btn({ background: C.blue, width: '100%', padding: '18px', fontSize: 18 })}
                >
                  Scan a badge
                </button>
              )}
              {camError && <div style={{ color: C.warn, marginTop: 8, fontSize: 14 }}>{camError}</div>}
            </div>

            {/* manual code */}
            <form
              onSubmit={(e) => { e.preventDefault(); if (manual.trim()) { record(manual, null, true); setManual('') } }}
              style={{ display: 'flex', gap: 8, marginBottom: 12 }}
            >
              <input
                value={manual}
                onChange={(e) => setManual(e.target.value)}
                placeholder="Enter code, e.g. ABC-0042"
                aria-label="Enter a participant code by hand"
                style={{
                  flex: 1, padding: 14, fontSize: 16, borderRadius: 10,
                  border: `1px solid ${C.line}`, background: C.card, color: C.text,
                  textTransform: 'uppercase', minWidth: 0,
                }}
              />
              <button type="submit" style={btn({ background: C.card })}>Add</button>
            </form>

            {/* find by name — badge lost entirely */}
            <input
              value={search}
              onChange={(e) => runSearch(e.target.value)}
              placeholder="No badge? Search by name or email"
              aria-label="Search for someone by name or email"
              style={{
                width: '100%', padding: 14, fontSize: 16, borderRadius: 10,
                border: `1px solid ${C.line}`, background: C.card, color: C.text,
                boxSizing: 'border-box',
              }}
            />
            {hits.map((h) => (
              <button
                key={h.participant_code}
                onClick={() => { record(h.participant_code, null, true); setSearch(''); setHits([]) }}
                style={btn({
                  width: '100%', textAlign: 'left', marginTop: 8,
                  border: `1px solid ${C.line}`, fontWeight: 500, fontSize: 15,
                })}
              >
                <strong>{h.name}</strong>
                <span style={{ color: C.dim }}> · {h.participant_code}</span>
                {h.team_name && <span style={{ color: C.dim }}> · {h.team_name}</span>}
              </button>
            ))}

            {/* recent problems, so a volunteer can see what needs chasing */}
            {log.length > 0 && (
              <div style={{ marginTop: 22 }}>
                <div style={{ color: C.dim, fontSize: 13, marginBottom: 8 }}>Recent</div>
                {log.slice(0, 8).map((r, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex', justifyContent: 'space-between', gap: 8,
                      padding: '8px 0', borderBottom: `1px solid ${C.line}`, fontSize: 14,
                    }}
                  >
                    <span>{r.person?.name || r.code}</span>
                    <span style={{ color: toneFor(r.status) === 'ok' ? C.ok : C.warn }}>
                      {statusText[r.status] || r.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// Used when the app starts offline and cannot fetch the live config.
const KIND_FALLBACK = [
  { id: 'checkin', label: 'Check-in' },
  { id: 'lunch_d1', label: 'Lunch — Day 1' },
  { id: 'dinner_d1', label: 'Dinner — Day 1' },
  { id: 'breakfast_d2', label: 'Breakfast — Day 2' },
  { id: 'lunch_d2', label: 'Lunch — Day 2' },
  { id: 'goodies', label: 'Goodie bag' },
  { id: 'certificate', label: 'Certificate' },
]

// The event comes first: with several running the feature, the screen asks which.
export default forEvent(Scan, 'scanKinds', 'Scanner', 'dark')
