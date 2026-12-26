import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import QRCode from 'qrcode'
import { useQrCamera } from '../lib/useQrCamera.js'
import { entryFromUrl } from '../lib/dayEntry.js'
import { bounds, attendance } from '../../lib/day.js'
import { readCode, setEvent, adoptEventFromCode, enqueue, enqueueRating, enqueueMissed, saveServerReports, loadServerReports, pending, pendingCount, acknowledge, merge, saveServerScans, loadServerScans, saveServerRatings, loadServerRatings, newScanId } from '../lib/dayQueue.js'

// The attendee's day: the agenda by hall, their own check-ins, and one big
// button that scans the poster at a hall door.
//
// The pass in the URL (?r=<registration>&s=<signature>) is the only sign-in. A
// scan is written to this phone first and sent when it can be; the server
// replies with its whole list of this person's scans, and the screen shows the
// two merged, so a phone that lost its storage still shows the day so far.
//
// A talk the person checked in to can be rated (stars, tags the event offers, a short
// comment); the sheet opens after a check-out scan and from the talk's own row. A rating is
// queued like a scan and may be sent before its check-in has synced: the server keeps it
// queued here until the check-in is there. With no ratingTags in the event, nothing shows.
//
// A talk that is about to start (20 minutes before, as the server's window) or has started has a "Missed a scan?" link: In or Out and an optional note, queued
// like a rating and sent with the next sync. The organisers accept or decline each report; until
// then the talk says "Reported, waiting for the organisers". The link shows only when the event
// has missed-scan reports on.
//
// There is no hall picker. Without a camera, or when it is denied, the person
// shows their own pass QR and the hall crew scan it (the crew screen records it).

const SYNC_MS = 60_000
const C = { bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', text: '#f5f7fa', dim: '#9aa0a6', ok: '#1e8e3e', warn: '#b06000', bad: '#a50e0e', blue: '#4285f4' }
const PASS_KEY = 'ca_day_pass'

const read = (k, f) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : f } catch { return f } }
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* storage full or blocked: not saved, nothing else depends on it */ } }

// What the address means: the pass in it (saved for next time) or the one saved on this phone,
// and a hall code when a poster was scanned with the phone's own camera (?h=).
function readEntry() {
  const e = entryFromUrl(window.location.href, read(PASS_KEY, null))
  const p = new URLSearchParams(window.location.search)
  if (p.get('r') && p.get('s')) write(PASS_KEY, e.pass)
  return e
}

// A hall poster's QR: the code itself, or a link carrying it as ?h=.
function hallCodeOf(raw) {
  let text = String(raw || '').trim()
  if (/^https?:\/\//i.test(text)) { try { text = new URL(text).searchParams.get('h') || '' } catch { return null } }
  const parts = text.split('.')
  return parts.length === 5 && parts[0] === 'CA1' ? text : null
}

const clock = (ms, tz) => new Date(ms).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz })

function sessionState(session, live, now) {
  const b = bounds(session, live?.[session.key])
  if (now > b.end) return 'ended'
  return now >= b.start ? 'live' : 'upcoming'
}

// The scan's outcome in words. Never an error: a scan is stored whatever the time.
function say(res, day, at, action = 'in') {
  const session = day?.sessions.find((s) => s.key === res?.session_key)
  const title = session?.title || 'the talk'
  const verb = action === 'out' ? 'Checked out of' : 'Checked in to'
  const mins = session ? Math.round(Math.abs(session.starts_at - at) / 60_000) : null
  const span = (n, tail) => (n === null ? '' : n === 0 ? ' — right on time' : ` — ${n} ${n === 1 ? 'minute' : 'minutes'} ${tail}`)
  switch (res?.note) {
    case 'ok': return { tone: 'ok', text: `${verb} ${title}` }
    case 'early': return { tone: 'ok', text: `${verb} ${title}${span(mins, 'early')}` }
    case 'late': return { tone: 'ok', text: `${verb} ${title}${span(mins, 'after it started')}` }
    case 'between': return { tone: 'ok', text: `Saved. Nothing is on in that hall right now; closest is ${title}.` }
    case 'clock': return { tone: 'ok', text: `${verb} ${title}. Your phone's clock looks ahead, so the time was set by the server.` }
    case 'no_session': return { tone: 'warn', text: 'Saved, but that hall has no talk on the agenda.' }
    case 'unknown_hall': case 'bad_code': case 'wrong_event': case 'unsigned':
      return { tone: 'bad', text: 'That is not a code for this event. Look for the hall poster by the door.' }
    case 'limit': return { tone: 'warn', text: 'This pass has made a lot of scans already. Ask the hall crew.' }
    default: return { tone: 'warn', text: 'Saved on this phone. It will check in as soon as there is signal.' }
  }
}

export default function Day() {
  const [entry] = useState(readEntry)
  const pass = entry.pass
  const loadedAt = useRef(Date.now())
  const posterDone = useRef(false)
  const [day, setDay] = useState(() => read(`ca_day_cache_${pass?.r}`, null))
  const [scans, setScans] = useState([])
  const [waiting, setWaiting] = useState(0)
  const [online, setOnline] = useState(true)
  const [denied, setDenied] = useState(false)
  const [camera, setCamera] = useState(false)
  const [result, setResult] = useState(null)
  const [passQr, setPassQr] = useState(null)
  const [sheet, setSheet] = useState(null)
  const [rated, setRated] = useState([])
  const [reports, setReports] = useState([])
  const [missedFor, setMissedFor] = useState(null)
  const [now, setNow] = useState(Date.now())
  const last = useRef({ raw: null, at: 0 })
  const busy = useRef(false)
  const again = useRef(false)
  const dayRef = useRef(day)
  dayRef.current = day
  const auth = useMemo(() => (pass ? { Authorization: `Bearer ${pass.r}.${pass.s}` } : null), [pass])

  const refresh = useCallback(() => {
    setScans(merge(pending().scans, loadServerScans()))
    setWaiting(pendingCount())
    setRated(loadServerRatings())
    setReports(loadServerReports())
  }, [])

  // One sync: send what waits, clear what the server names, take its full list.
  const sync = useCallback(async () => {
    if (!auth) return null
    // Another sync is in flight and may have read the queue before this scan joined it: go again after.
    if (busy.current) { again.current = true; return null }
    busy.current = true
    let reply = null
    try {
      const body = pending()
      const r = await fetch('/api/day/sync', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      if (!r.ok) { if (r.status === 401 || r.status === 404) setDay((d) => d || { error: r.status }); setOnline(r.status < 500); return null }
      const d = await r.json()
      acknowledge(d.stored)
      saveServerScans(d.scans)
      if (d.ratings) saveServerRatings(d.ratings)
      if (d.reports) saveServerReports(d.reports)
      setOnline(true)
      reply = d
    } catch {
      setOnline(false)
    } finally {
      busy.current = false
      refresh()
    }
    if (again.current) { again.current = false; return (await sync()) || reply }
    return reply
  }, [auth, refresh])

  const load = useCallback(async () => {
    if (!auth) return
    try {
      const r = await fetch('/api/day', { headers: auth })
      if (r.status === 401 || r.status === 404) { setDay({ error: r.status }); return }
      const d = await r.json()
      if (!d.ok) return
      setEvent(d.event.slug)
      write(`ca_day_cache_${pass.r}`, d)
      saveServerScans(d.scans)
      if (d.ratings) saveServerRatings(d.ratings)
      if (d.reports) saveServerReports(d.reports)
      setDay(d)
      setOnline(true)
      await sync()
    } catch { setOnline(false) } finally { refresh() }
  }, [auth, pass, sync, refresh])

  useEffect(() => { if (dayRef.current?.event) setEvent(dayRef.current.event.slug); refresh(); load() }, [load, refresh])
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now())
      if (document.visibilityState === 'visible') sync()
    }, SYNC_MS)
    return () => clearInterval(t)
  }, [sync])

  // The pass QR for the hall crew, drawn here from the pass link.
  useEffect(() => {
    if (!pass) return
    QRCode.toString(`${window.location.origin}/pass?r=${encodeURIComponent(pass.r)}&s=${encodeURIComponent(pass.s)}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then(setPassQr, () => {})
  }, [pass])

  const onCode = useCallback(async (raw, at) => {
    const code = hallCodeOf(raw)
    const t = at || Date.now()
    if (last.current.raw === raw && t - last.current.at < 5000) return
    last.current = { raw, at: t }
    if (!code) { setResult({ tone: 'bad', text: 'That is not a hall code. Look for the poster by the hall door.' }); return }
    adoptEventFromCode(code) // a poster scanned before /api/day ever loaded here: queue it under its own event
    const id = newScanId()
    enqueue({ id, code, at: t })
    refresh()
    setResult({ tone: 'warn', text: 'Saved on this phone. Sending…' })
    const d = await sync()
    const res = d?.results?.find((x) => x.id === id)
    const action = readCode(code).action
    setResult(res ? say(res, dayRef.current, t, action) : { tone: 'warn', text: 'Saved on this phone. It will check in as soon as there is signal.' })
    // Leaving a talk is the moment to rate it.
    // Only for a talk this person has an in for (merged scans, so a crew scan counts), never on a stray out.
    const had = merge(pending().scans, loadServerScans()).some((x) => x.action === 'in' && x.session_key === res?.session_key)
    if (action === 'out' && res?.session_key && had && dayRef.current?.event?.ratingTags) setSheet(res.session_key)
  }, [sync, refresh])

  // A poster scanned with the phone's own camera lands here as /day?h=<code>: record it once, then
  // take ?h= out of the address so a reload does not scan it again.
  useEffect(() => {
    if (posterDone.current || !entry.strip) return
    posterDone.current = true
    try { const u = new URL(window.location.href); u.searchParams.delete('h'); window.history.replaceState(null, '', u.pathname + u.search + u.hash) } catch { /* the address stays as it is */ }
    if (entry.hallCode && pass) onCode(entry.hallCode, loadedAt.current)
  }, [entry, pass, onCode])

  const saveRating = useCallback((r) => {
    enqueueRating({ ...r, rated_at: Date.now() })
    setSheet(null)
    refresh()
    sync()
  }, [sync, refresh])

  const saveMissed = useCallback((m) => {
    enqueueMissed({ ...m, id: newScanId() })
    setMissedFor(null)
    refresh()
    sync()
  }, [sync, refresh])

  const { videoRef, canvasRef, error } = useQrCamera(camera, onCode)
  const noCamera = denied || Boolean(error) || !navigator.mediaDevices?.getUserMedia
  useEffect(() => { if (error) { setDenied(true); setCamera(false) } }, [error])

  if (!pass) return <Shell><p>{entry.needsPass ? 'Open your pass link first (from your email), then scan the poster again.' : 'Open this from the link on your pass.'}</p></Shell>
  if (day?.error) return <Shell><p>This pass was not accepted for the day app. Open the link from your confirmation email, or ask an organiser.</p></Shell>
  if (!day?.event) return <Shell><p style={{ color: C.dim }}>Loading…</p></Shell>

  const tz = day.event.timezone
  const mine = attendance(
    scans.filter((s) => s.session_key).map((s) => ({ session_key: s.session_key, action: s.action, at: s.at })),
    day.sessions, day.live,
  )
  const ratingTags = day.event.ratingTags
  const checkedIn = new Set(scans.filter((s) => s.action === 'in' && s.session_key).map((s) => s.session_key))
  const queuedRatings = pending().ratings
  const ratingOf = (key) => queuedRatings.find((r) => r.session_key === key) || rated.find((r) => r.session_key === key) || null
  const missedOn = Boolean(day.event.missedScans)
  // Open reports: what the server holds plus what is still queued on this phone, one per id.
  const openReports = [...new Map([...reports, ...pending().missed.map((m) => ({ id: m.id, session_key: m.session, action: m.action }))].map((r) => [r.id, r])).values()]
  const attended = day.sessions.filter((s) => s.countable && mine[s.key])

  return (
    <Shell>
      <h1 style={{ margin: '0 0 4px', fontSize: 22, color: C.text }}>{day.event.title}</h1>
      <p style={{ margin: '0 0 16px', color: C.dim }}>{day.me.name} · {attended.length} {attended.length === 1 ? 'talk' : 'talks'} checked in</p>

      {waiting > 0 && <p role="status" style={{ background: C.warn, padding: 10, borderRadius: 8 }}>{waiting} waiting to send{online ? '' : ' — no signal, they are safe on this phone'}</p>}
      {waiting === 0 && !online && <p role="status" style={{ color: C.dim }}>Offline — showing the last schedule this phone saw.</p>}

      <section aria-label="Scan">
        {!noCamera && !camera && <button onClick={() => setCamera(true)} style={bigButton}>Scan the hall code</button>}
        {camera && !noCamera && (
          <div>
            <video ref={videoRef} playsInline muted style={{ width: '100%', borderRadius: 12 }} />
            <canvas ref={canvasRef} hidden />
            <button onClick={() => setCamera(false)} style={{ ...bigButton, background: C.card, marginTop: 8 }}>Close camera</button>
          </div>
        )}
        {noCamera && (
          <div>
            <p style={{ fontSize: 18, fontWeight: 600 }}>No camera? Ask the hall crew to scan your pass.</p>
            {passQr && <div role="img" aria-label={`Pass code for ${day.me.name}`} style={{ background: '#fff', padding: 12, borderRadius: 8, maxWidth: 280 }} dangerouslySetInnerHTML={{ __html: passQr }} />}
          </div>
        )}
        {result && <p role="status" style={{ background: C[result.tone], padding: 12, borderRadius: 8, fontSize: 17 }}>{result.text}</p>}
      </section>

      {(day.extras || []).map((x, i) => <section key={x.id ?? i} style={card}>{x.title}{x.body ? <p>{x.body}</p> : null}</section>)}

      {day.halls.map((hall) => (
        <section key={hall.key} style={card}>
          <h2 style={{ margin: '0 0 8px', fontSize: 17, color: C.text }}>{hall.name}</h2>
          {day.sessions.filter((s) => s.hall_key === hall.key).map((s) => {
            const state = sessionState(s, day.live, now)
            const m = mine[s.key]
            return (
              <div key={s.key} style={{ padding: '8px 0', borderTop: `1px solid ${C.line}`, opacity: state === 'ended' && !m ? 0.6 : 1 }}>
                <div style={{ color: C.dim, fontSize: 13 }}>{clock(s.starts_at, tz)}–{clock(s.ends_at, tz)} · {{ upcoming: 'Upcoming', live: 'Live now', ended: 'Ended' }[state]}</div>
                <div style={{ fontWeight: 600 }}>{s.title}</div>
                {m && <div style={{ color: '#7bd88f', fontSize: 14 }}>You checked in at {clock(m.in, tz)}</div>}
                {openReports.filter((r) => r.session_key === s.key).map((r) => (
                  <div key={r.id} style={{ color: C.dim, fontSize: 14 }}>Reported {r.action === 'out' ? 'leaving' : 'arriving'}, waiting for the organisers</div>
                ))}
                {missedOn && s.kind !== 'break' && now >= Math.min(bounds(s, day.live?.[s.key]).start, s.starts_at) - 20 * 60_000 && (
                  <button onClick={() => setMissedFor(s.key)} style={linkButton}>Missed a scan?</button>
                )}
                {ratingTags && checkedIn.has(s.key) && (
                  <button onClick={() => setSheet(s.key)} style={linkButton}>
                    {ratingOf(s.key) ? `Your rating: ${'★'.repeat(ratingOf(s.key).stars)} · change` : 'Rate this talk'}
                  </button>
                )}
              </div>
            )
          })}
        </section>
      ))}
      {missedFor && missedOn && (
        <MissedSheet session={day.sessions.find((x) => x.key === missedFor)} onSave={saveMissed} onClose={() => setMissedFor(null)} />
      )}
      {sheet && ratingTags && (
        <RatingSheet
          session={day.sessions.find((x) => x.key === sheet)}
          tags={ratingTags}
          initial={ratingOf(sheet)}
          onSave={saveRating}
          onClose={() => setSheet(null)}
        />
      )}
    </Shell>
  )
}

// The rating sheet: stars, the event's tag chips, an optional comment. Saving queues it on the phone.
function RatingSheet({ session, tags, initial, onSave, onClose }) {
  const [stars, setStars] = useState(initial?.stars || 0)
  const [picked, setPicked] = useState(initial?.tags || [])
  const [comment, setComment] = useState(initial?.comment || '')
  if (!session) return null
  const toggle = (t) => setPicked((p) => (p.includes(t) ? p.filter((x) => x !== t) : [...p, t]))
  return (
    <div role="dialog" aria-modal="true" aria-label={`Rate ${session.title}`} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', zIndex: 10 }}>
      <div style={{ background: C.card, width: '100%', maxWidth: 560, borderRadius: '16px 16px 0 0', padding: 16, maxHeight: '90vh', overflowY: 'auto' }}>
        <h2 style={{ margin: '0 0 12px', fontSize: 18, color: C.text }}>How was {session.title}?</h2>
        <div role="radiogroup" aria-label="Stars" style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} role="radio" aria-checked={stars === n} aria-label={`${n} ${n === 1 ? 'star' : 'stars'}`} onClick={() => setStars(n)}
              style={{ flex: 1, padding: '10px 0', fontSize: 28, background: 'transparent', border: `1px solid ${stars === n ? C.blue : C.line}`, borderRadius: 10, color: n <= stars ? '#fbbc04' : C.dim, cursor: 'pointer' }}>★</button>
          ))}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          {tags.map((t) => (
            <button key={t} aria-pressed={picked.includes(t)} onClick={() => toggle(t)}
              style={{ padding: '8px 12px', borderRadius: 999, border: `1px solid ${picked.includes(t) ? C.blue : C.line}`, background: picked.includes(t) ? C.blue : 'transparent', color: C.text, fontSize: 14, cursor: 'pointer' }}>{t}</button>
          ))}
        </div>
        <textarea value={comment} maxLength={600} onChange={(e) => setComment(e.target.value)} placeholder="Anything to add? (optional)" aria-label="Comment" rows={3}
          style={{ width: '100%', boxSizing: 'border-box', background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 8, padding: 10, font: 'inherit' }} />
        <div style={{ color: C.dim, fontSize: 12, textAlign: 'right' }}>{comment.length}/600</div>
        <button disabled={!stars} onClick={() => onSave({ session_key: session.key, stars, tags: picked, comment })} style={{ ...bigButton, marginTop: 8, padding: '14px 16px', opacity: stars ? 1 : 0.5 }}>Send rating</button>
        <button onClick={onClose} style={{ ...bigButton, marginTop: 8, padding: '12px 16px', background: 'transparent', border: `1px solid ${C.line}`, fontSize: 16 }}>Not now</button>
      </div>
    </div>
  )
}

// The missed-scan form: In or Out, an optional note. Saving queues it on the phone.
function MissedSheet({ session, onSave, onClose }) {
  const [action, setAction] = useState('in')
  const [note, setNote] = useState('')
  if (!session) return null
  return (
    <div role="dialog" aria-modal="true" aria-label={`Missed a scan at ${session.title}`} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', zIndex: 10 }}>
      <div style={{ background: C.card, width: '100%', maxWidth: 560, borderRadius: '16px 16px 0 0', padding: 16, maxHeight: '90vh', overflowY: 'auto' }}>
        <h2 style={{ margin: '0 0 4px', fontSize: 18, color: C.text }}>Missed a scan at {session.title}?</h2>
        <p style={{ margin: '0 0 12px', color: C.dim, fontSize: 14 }}>Tell the organisers which scan is missing. They look at each one and decide.</p>
        <div role="radiogroup" aria-label="Which scan" style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          {[['in', 'Coming in'], ['out', 'Leaving']].map(([v, label]) => (
            <button key={v} role="radio" aria-checked={action === v} onClick={() => setAction(v)}
              style={{ flex: 1, padding: '12px 0', fontSize: 16, background: action === v ? C.blue : 'transparent', border: `1px solid ${action === v ? C.blue : C.line}`, borderRadius: 10, color: C.text, cursor: 'pointer' }}>{label}</button>
          ))}
        </div>
        <textarea value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="What happened? (optional)" aria-label="Note" rows={3}
          style={{ width: '100%', boxSizing: 'border-box', background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 8, padding: 10, font: 'inherit' }} />
        <button onClick={() => onSave({ session: session.key, action, note })} style={{ ...bigButton, marginTop: 8, padding: '14px 16px' }}>Send report</button>
        <button onClick={onClose} style={{ ...bigButton, marginTop: 8, padding: '12px 16px', background: 'transparent', border: `1px solid ${C.line}`, fontSize: 16 }}>Not now</button>
      </div>
    </div>
  )
}

const linkButton = { marginTop: 4, padding: '6px 0', background: 'none', border: 0, color: C.blue, fontSize: 14, cursor: 'pointer' }
const bigButton = { display: 'block', width: '100%', padding: '22px 16px', fontSize: 20, fontWeight: 700, color: '#fff', background: C.blue, border: 0, borderRadius: 14, cursor: 'pointer' }
const card = { background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: 14, margin: '16px 0' }

function Shell({ children }) {
  return <main style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 16, font: '16px/1.5 system-ui, sans-serif', maxWidth: 560, margin: '0 auto' }}>{children}</main>
}
