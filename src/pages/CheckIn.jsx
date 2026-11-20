import { useState, useEffect, useRef, useCallback } from 'react'
import { useQrCamera } from '../lib/useQrCamera.js'

// The door of a community event.
//
// A volunteer types a desk code once, and then does one of two things for
// everybody who arrives: points the phone at the QR on their pass, or types two
// letters of their name. Both are first-class. The pass is quicker; the name is
// what works for somebody whose phone is flat, whose email went to spam, or who
// registered before passes existed.
//
// It keeps the badge scanner's habits, because they are the part that was
// proven at a door: plain elements and huge targets rather than the design
// system, one full-bleed colour per result readable at arm's length, every
// check-in saved on the device first so venue wifi failing never loses one, and
// NOTHING that tells a volunteer to turn somebody away. A second scan says when
// they arrived. A pass for another event says which event. Every result
// that is not a welcome ends in "find an organiser", never "refuse".

const CODE_KEY = 'ba_desk_code'
const QUEUE_KEY = 'ba_checkin_queue'
const ROSTER_KEY = 'ba_checkin_roster'
// HOW LONG THE LIST KEEPS RELOADING ITSELF after the last check-in or Refresh.
// A phone left on this page used to fetch the whole roster every fifteen
// seconds for as long as it stayed open. Past this the list stays as it was
// and a button reloads it. The queue still syncs every fifteen seconds, which
// costs nothing while it is empty, so a check-in is never left behind.
const LIVE_MS = 10 * 60000

const C = {
  bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', text: '#f5f7fa', dim: '#9aa0a6',
  ok: '#1e8e3e', warn: '#b06000', bad: '#a50e0e', blue: '#4285f4',
}

const read = (k, f) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : f } catch { return f } }
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* the in-memory copy still works */ } }
const newId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
const time = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true }) : '')

// What a QR held: a pass link, ?r=<registration>&s=<signature>.
function readPass(raw) {
  try {
    const u = new URL(String(raw).trim())
    const r = u.searchParams.get('r')
    const s = u.searchParams.get('s')
    return r && s ? { r, s } : null
  } catch {
    return null
  }
}

// One sentence per outcome, and a tone. `warn` asks the volunteer to look up,
// not to refuse — the person is let in on every one of them.
function verdict(res, roster) {
  const name = res.person?.name || roster[res.r]?.n || ''
  switch (res.status) {
    case 'checked_in': return { tone: 'ok', head: name ? `Welcome, ${name}` : 'Checked in', sub: res.replay ? 'Already recorded from this phone.' : '' }
    case 'queued': return { tone: 'ok', head: name ? `Welcome, ${name}` : 'Saved', sub: 'No signal — saved on this phone, it will sync by itself. Keep going.' }
    case 'already': return { tone: 'warn', head: `${name || 'They'} checked in at ${time(res.at)}`, sub: `${res.desk ? `At ${res.desk}. ` : ''}Let them in — this is just a second scan.` }
    case 'wrong_event': return { tone: 'warn', head: `This pass is for ${res.eventTitle || 'another event'}`, sub: `${name ? `${name} is` : 'They are'} not on this event's list. Find an organiser — they can sort it out in a minute.` }
    case 'invalid_pass': return { tone: 'bad', head: 'That pass did not check out', sub: 'Search their name instead. If they are not there, find an organiser.' }
    default: return { tone: 'bad', head: 'Not found', sub: 'Search their name instead. If they are not there, find an organiser.' }
  }
}

export default function CheckIn() {
  const [code, setCode] = useState(() => read(CODE_KEY, ''))
  const [typed, setTyped] = useState('')
  const [desk, setDesk] = useState(null)
  const [loginError, setLoginError] = useState(null)
  const [roster, setRoster] = useState(() => read(ROSTER_KEY, {}))
  const [queued, setQueued] = useState(() => read(QUEUE_KEY, []).length)
  const [result, setResult] = useState(null)
  const [q, setQ] = useState('')
  const [camera, setCamera] = useState(false)
  const lastRaw = useRef({ raw: null, at: 0 })
  const liveUntil = useRef(0)
  const [paused, setPaused] = useState(false)
  const auth = useCallback(() => ({ Authorization: `Bearer ${code}` }), [code])

  // ── signing in ──
  const open = useCallback(async (c) => {
    try {
      const r = await fetch('/api/checkin/desk', { headers: { Authorization: `Bearer ${c}` } })
      if (r.status === 401) {
        write(CODE_KEY, ''); setCode(''); setDesk(null)
        setLoginError('That desk code was not accepted. Check it with an organiser — it may have been switched off.')
        return
      }
      const d = await r.json()
      if (d.ok) { setDesk(d); write(CODE_KEY, c); setCode(c); setLoginError(null) }
    } catch {
      // Offline with a code already saved: keep working from the cached roster.
      if (read(CODE_KEY, '')) setDesk((x) => x || { desk: 'Door', event: { title: 'Offline — using the saved list' } })
      else setLoginError('No connection. Connect once to sign in; after that it works offline.')
    }
  }, [])

  useEffect(() => { if (code) open(code) }, [code, open])

  // ── the list ──
  const loadRoster = useCallback(async () => {
    if (!code) return
    try {
      const r = await fetch('/api/checkin/roster', { headers: auth() })
      const d = await r.json()
      if (!d.ok) return
      const map = {}
      for (const p of d.roster) map[p.r] = p
      // Anything still queued on this phone is checked in, whatever the server
      // has heard so far.
      for (const it of read(QUEUE_KEY, [])) if (map[it.r]) map[it.r].at = map[it.r].at || it.scanned_at
      write(ROSTER_KEY, map); setRoster(map)
    } catch { /* keep the cached list */ }
  }, [code, auth])

  // ── the queue ──
  const flush = useCallback(async () => {
    const items = read(QUEUE_KEY, [])
    if (!items.length || !code) return null
    try {
      const r = await fetch('/api/checkin', {
        method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ items }),
      })
      if (!r.ok) return null
      const d = await r.json()
      // Drop only what the server gave a verdict on. A partial answer must
      // never lose a check-in: the person is already inside.
      const done = new Set(d.results.map((x) => x.client_scan_id))
      const left = read(QUEUE_KEY, []).filter((x) => !done.has(x.client_scan_id))
      write(QUEUE_KEY, left); setQueued(left.length)
      return d.results
    } catch {
      return null
    }
  }, [code, auth])

  // Somebody is at the door: keep the list fresh for another LIVE_MS.
  const stayLive = useCallback(() => {
    liveUntil.current = Date.now() + LIVE_MS
    setPaused(false)
  }, [])

  useEffect(() => {
    if (!desk) return undefined
    stayLive()
    loadRoster()
    const t = setInterval(() => {
      flush().then(() => {
        if (Date.now() > liveUntil.current) { setPaused(true); return }
        // A hidden tab is nobody at the door. It still counts down.
        if (!document.hidden) loadRoster()
      })
    }, 15000)
    const online = () => flush().then(() => loadRoster())
    window.addEventListener('online', online)
    return () => { clearInterval(t); window.removeEventListener('online', online) }
  }, [desk, flush, loadRoster, stayLive])

  // One check-in: saved on the phone first, then sent. The verdict shown is the
  // server's when it answers, and an honest "saved, will sync" when it cannot.
  const checkIn = useCallback(async ({ r, s = null, manual }) => {
    stayLive()
    const known = roster[r]
    if (known?.at) { setResult(verdict({ status: 'already', r, at: known.at, person: { name: known.n } }, roster)); return }
    const item = { client_scan_id: newId(), r, s, manual, scanned_at: new Date().toISOString() }
    const list = [...read(QUEUE_KEY, []), item]
    write(QUEUE_KEY, list); setQueued(list.length)
    const results = await flush()
    const mine = results?.find((x) => x.client_scan_id === item.client_scan_id)
    const res = mine || { status: 'queued', r }
    if (res.status === 'checked_in' || res.status === 'queued' || res.status === 'already') {
      const at = res.at || item.scanned_at
      setRoster((m) => {
        const next = m[r] ? { ...m, [r]: { ...m[r], at: m[r].at || at } } : m
        write(ROSTER_KEY, next); return next
      })
    }
    setResult(verdict({ ...res, r }, roster))
    setQ('')
  }, [roster, flush, stayLive])

  const onCode = useCallback((raw) => {
    const now = Date.now()
    // The same QR held in front of the lens is one arrival, not thirty.
    if (raw === lastRaw.current.raw && now - lastRaw.current.at < 4000) return
    lastRaw.current = { raw, at: now }
    const pass = readPass(raw)
    if (!pass) { setResult(verdict({ status: 'unknown' }, roster)); return }
    checkIn({ r: pass.r, s: pass.s, manual: false })
  }, [checkIn, roster])

  const cam = useQrCamera(camera, onCode)

  // ── signed out ──
  if (!desk) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 24 }}>
        <div style={{ maxWidth: 420, margin: '10vh auto' }}>
          <p style={{ color: C.blue, fontSize: 12, fontWeight: 700, letterSpacing: 1, margin: 0 }}>CHECK-IN</p>
          <h1 style={{ fontSize: 26, margin: '6px 0 6px', color: C.text }}>At the door</h1>
          <p style={{ color: C.dim, fontSize: 14.5, margin: '0 0 18px' }}>Type the desk code an organiser gave you. It stays on this phone.</p>
          {loginError && <p style={{ background: '#3a1d1b', color: '#ff9d95', padding: '10px 12px', borderRadius: 8, fontSize: 14 }}>{loginError}</p>}
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="ABCD-EFGH-JKLM" aria-label="Desk code"
                 autoCapitalize="characters" autoComplete="off"
                 style={{ width: '100%', padding: '15px 14px', borderRadius: 10, border: `1px solid ${C.line}`,
                          background: C.card, color: C.text, fontSize: 20, letterSpacing: 2, marginBottom: 10, fontFamily: 'ui-monospace, monospace' }} />
          <button type="button" onClick={() => typed.trim() ? open(typed.trim()) : setLoginError('Type the desk code first.')}
                  style={{ width: '100%', padding: 16, borderRadius: 10, border: 'none', fontSize: 17, fontWeight: 600, background: C.blue, color: '#fff', cursor: 'pointer' }}>
            Start checking in
          </button>
        </div>
      </div>
    )
  }

  // ── the door ──
  const people = Object.values(roster)
  const arrived = people.filter((p) => p.at).length
  const needle = q.trim().toLowerCase()
  const matches = needle.length < 2 ? [] : people
    .filter((p) => p.n.toLowerCase().split(/\s+/).some((w) => w.startsWith(needle)) || p.n.toLowerCase().includes(needle))
    .slice(0, 8)
  const v = result
  const bg = v ? { ok: C.ok, warn: C.warn, bad: C.bad }[v.tone] : C.card

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: '16px 16px 48px' }}>
      <div style={{ maxWidth: 520, margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 17, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{desk.event?.title}</div>
            <div style={{ color: C.dim, fontSize: 13 }}>{desk.desk} · {arrived} of {people.length} in{queued ? ` · ${queued} waiting to sync` : ''}</div>
          </div>
          <button type="button" onClick={() => { write(CODE_KEY, ''); setCode(''); setDesk(null); setTyped('') }}
                  style={{ background: 'none', border: 'none', color: C.dim, fontSize: 13, cursor: 'pointer' }}>Sign out</button>
        </div>

        {paused && (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
            background: C.card, border: `1px solid ${C.line}`, padding: '10px 12px',
            borderRadius: 10, fontSize: 13.5, marginTop: 12, color: C.dim,
          }}
          >
            <span>List not refreshed for {LIVE_MS / 60000} minutes. Check-ins still sync.</span>
            <button type="button" onClick={() => { stayLive(); loadRoster() }}
                    style={{ padding: '8px 14px', borderRadius: 8, border: 'none', flex: 'none', fontSize: 13.5,
                             fontWeight: 600, cursor: 'pointer', background: C.blue, color: '#fff' }}>
              Refresh
            </button>
          </div>
        )}

        <div role="status" aria-live="assertive"
             style={{ background: bg, borderRadius: 14, padding: '22px 18px', margin: '14px 0', minHeight: 96 }}>
          {v ? (
            <>
              <div style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.2 }}>{v.head}</div>
              {v.sub && <div style={{ fontSize: 15, marginTop: 6, opacity: 0.95 }}>{v.sub}</div>}
            </>
          ) : (
            <div style={{ color: C.dim, fontSize: 15 }}>Scan a pass, or type a name below.</div>
          )}
        </div>

        <button type="button" onClick={() => setCamera((x) => !x)}
                style={{ width: '100%', padding: 16, borderRadius: 12, border: 'none', fontSize: 17, fontWeight: 600,
                         background: camera ? C.card : C.blue, color: '#fff', cursor: 'pointer', marginBottom: 10 }}>
          {camera ? 'Stop camera' : 'Scan a pass'}
        </button>
        {cam.error && <p style={{ color: '#ffcf8a', fontSize: 14 }}>{cam.error}</p>}
        {camera && (
          <video ref={cam.videoRef} playsInline muted
                 style={{ width: '100%', borderRadius: 12, background: '#000', marginBottom: 10, maxHeight: 340, objectFit: 'cover' }} />
        )}
        <canvas ref={cam.canvasRef} style={{ display: 'none' }} />

        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Or type a name" aria-label="Search by name"
               autoComplete="off"
               style={{ width: '100%', padding: '15px 14px', borderRadius: 12, border: `1px solid ${C.line}`,
                        background: C.card, color: C.text, fontSize: 18 }} />
        {needle.length >= 2 && matches.length === 0 && (
          <p style={{ color: C.dim, fontSize: 14.5 }}>Nobody by that name on this event&apos;s list. Try another spelling, or find an organiser.</p>
        )}
        {matches.map((p) => (
          <button key={p.r} type="button" onClick={() => checkIn({ r: p.r, manual: true })}
                  style={{ display: 'block', width: '100%', textAlign: 'left', marginTop: 8, padding: '14px 14px',
                           borderRadius: 12, border: `1px solid ${C.line}`, background: C.card, color: C.text, cursor: 'pointer' }}>
            <div style={{ fontSize: 18, fontWeight: 600 }}>{p.n}</div>
            <div style={{ fontSize: 13.5, color: p.at ? '#7ee2a0' : C.dim, marginTop: 2 }}>
              {[p.o, p.at ? `in since ${time(p.at)}` : 'tap to check in'].filter(Boolean).join(' · ')}
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}
