import { useState, useEffect, useCallback, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'

// A team's own page. The only screen a participant ever writes to.
//
// Written for the conditions it is actually used in, which are not a desk and a
// laptop: a phone, at one in the morning, on venue wifi that is holding up four
// hundred other devices, by somebody who has been awake for nineteen hours and
// has typed six hundred words they cannot face typing again.
//
// THE WORK IS SAVED LOCALLY BEFORE IT IS SAVED ANYWHERE. Every keystroke goes
// to localStorage against the team code. A dropped connection, a dead battery
// or a mis-tapped back button costs nothing, and the draft is still there on
// the next device they open the link on. This is the single most valuable thing
// on the page and it costs four lines.
//
// IT NEVER CLAIMS A SAVE IT DID NOT GET. Same rule as the feedback form, for
// the same reason: fetch does not throw on a 4xx, so the obvious version says
// "saved" on a 500. Both r.ok and d.ok are checked, and the local draft is only
// cleared once the server has confirmed a version number.
//
// UNSAVED IS VISIBLE AT ALL TIMES. A form that looks identical whether or not
// it has been submitted is how people go to bed believing they entered.
//
// THE THREE WAYS TO BE TURNED AWAY GET THREE DIFFERENT ANSWERS. A broken link,
// a withdrawn place and not being on a team yet are unrelated problems with
// unrelated remedies. One "access denied" for all three sends everybody to the
// help desk to find out which they have.
//
// Plain elements rather than the design system, like the feedback form: this is
// reached by people who have never seen anything else we built, on whatever
// phone they own, and legibility beats consistency here.

const C = {
  bg: '#fbfbf9', card: '#fff', line: '#e3e3dd', text: '#17191c', dim: '#5b6069',
  accent: '#26415e', bad: '#c5221f', good: '#1e7a3c', amber: '#8a6100',
}

// The proposal, in the order a team actually thinks about it. Problem first,
// because a team that cannot name the problem has not got a solution yet, and
// the form should make that obvious to them rather than to a reviewer later.
// These ids are not free choices. They are the keys the review pipeline reads
// (coach/index.js SUBSTANTIVE); a friendlier name here means a team fills the
// form honestly and the coach sees the field as unanswered.
const FIELDS = [
  { id: 'problem', label: 'What problem are you solving?',
    hint: 'Who has it, and how do you know? One honest paragraph beats three confident ones.' },
  { id: 'target_users', label: 'Who is it for?',
    hint: 'A person you could name, not a market segment.' },
  { id: 'solution', label: 'What are you building?',
    hint: 'What it does. Not what it will do one day.' },
  { id: 'evidence', label: 'What makes you think it matters?',
    hint: 'Anything you have seen or been told. "We asked eleven people" is worth more than a statistic you found.' },
  { id: 'architecture', label: 'How are you building it?',
    hint: 'Languages, services, anything you are relying on.' },
  { id: 'links', label: 'Anything to look at?',
    hint: 'Repository, deployment, a video. Optional, and often the fastest way to be understood.' },
]

const draftKey = (team) => `team_draft_${team}`

/** "Bhavana L" → "Bhavana". Addressing somebody by their full name reads as a letter from a bank. */
const first = (name) => String(name || '').trim().split(/\s+/)[0]

const field = {
  width: '100%', padding: 12, fontSize: 16, borderRadius: 10,
  border: `1px solid ${C.line}`, background: C.card, color: C.text,
  fontFamily: 'inherit', boxSizing: 'border-box',
}

const primary = {
  width: '100%', padding: '15px 18px', fontSize: 16.5, fontWeight: 600,
  borderRadius: 10, border: 'none', cursor: 'pointer',
  background: C.accent, color: '#fff',
}

/**
 * Before there is a team, there is this.
 *
 * JOINING COMES FIRST, and that ordering is the whole design. At an event most
 * people are the second, third or fourth member of a team that already exists —
 * only one person in four ever needs to create one. Putting "start a team"
 * first is how you end up with four one-person teams called the same thing,
 * which is a real failure with a name: three registrations once spelled one
 * team three ways and became three teams with one member each.
 */
function JoinOrCreate({ query, you, onDone }) {
  const [joinCode, setJoinCode] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)

  const call = async (what, body) => {
    setBusy(what)
    setError(null)
    try {
      const r = await fetch(`/api/team/${what}?${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok || !d.ok) {
        // The server writes these, because it is the only side that knows
        // WHICH refusal happened. A generic message here would throw that away.
        setError(d.detail || 'That did not work. Try again in a moment.')
        setBusy(null)
        return
      }
      onDone()
    } catch {
      setError('Could not reach us. Check your connection and try again.')
      setBusy(null)
    }
  }

  return (
    <>
      <h1 style={{ fontSize: 26, margin: '0 0 8px' }}>You are not on a team yet</h1>
      <p style={{ color: C.dim, lineHeight: 1.6, margin: '0 0 28px' }}>
        Hello {first(you?.name)}. Either somebody has given you a code, or you are the one
        starting the team.
      </p>

      {error && (
        <p role="alert" style={{
          color: C.bad, background: '#fce8e6', padding: '10px 12px',
          borderRadius: 8, marginBottom: 18, lineHeight: 1.55,
        }}>
          {error}
        </p>
      )}

      <div style={{ borderTop: `1px solid ${C.line}`, paddingTop: 18 }}>
        <label htmlFor="joinCode" style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
          Someone gave me a code
        </label>
        <p id="joinCode-hint" style={{ color: C.dim, fontSize: 13.5, margin: '0 0 8px', lineHeight: 1.5 }}>
          Six characters. O, I and L never appear in one, so if you are reading a circle it is a zero.
        </p>
        <input
          id="joinCode"
          aria-describedby="joinCode-hint"
          value={joinCode}
          onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
          placeholder="K7F3QM"
          // A join code is not a word. Every one of these is off by default on
          // a phone keyboard and every one of them would corrupt what is typed.
          autoCapitalize="characters"
          autoCorrect="off"
          autoComplete="off"
          spellCheck="false"
          maxLength={12}
          style={{ ...field, letterSpacing: '0.14em', fontSize: 19, textTransform: 'uppercase' }}
        />
        <button
          type="button"
          onClick={() => call('join', { joinCode })}
          disabled={busy === 'join'}
          style={{ ...primary, marginTop: 10, opacity: busy === 'join' ? 0.7 : 1 }}
        >
          {busy === 'join' ? 'Joining…' : 'Join that team'}
        </button>
      </div>

      <div style={{ borderTop: `1px solid ${C.line}`, marginTop: 30, paddingTop: 18 }}>
        <label htmlFor="teamName" style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>
          I am starting a team
        </label>
        <p id="teamName-hint" style={{ color: C.dim, fontSize: 13.5, margin: '0 0 8px', lineHeight: 1.5 }}>
          Only one of you needs to do this. You will get a code to give the others — check nobody
          on your team has already made one.
        </p>
        <input
          id="teamName"
          aria-describedby="teamName-hint"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Team name"
          maxLength={80}
          style={field}
        />
        <button
          type="button"
          onClick={() => call('create', { name })}
          disabled={busy === 'create'}
          style={{
            ...primary, marginTop: 10,
            background: C.card, color: C.text, border: `1px solid ${C.line}`,
            opacity: busy === 'create' ? 0.7 : 1,
          }}
        >
          {busy === 'create' ? 'Creating…' : 'Start a team'}
        </button>
      </div>
    </>
  )
}

export default function Team() {
  const [params] = useSearchParams()
  const code = (params.get('c') || '').trim()
  const sig = (params.get('s') || '').trim()
  const query = `c=${encodeURIComponent(code)}&s=${encodeURIComponent(sig)}`

  const [state, setState] = useState({ status: 'loading' })
  const [fields, setFields] = useState({})
  const [saved, setSaved] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [justSaved, setJustSaved] = useState(false)
  const teamCode = useRef(null)

  useEffect(() => {
    if (!code || !sig) {
      setState({ status: 'dead', kind: 'bad_link' })
      return undefined
    }
    let cancelled = false
    ;(async () => {
      try {
        const r = await fetch(`/api/team?${query}`)
        const d = await r.json().catch(() => ({}))
        if (cancelled) return
        if (!r.ok || !d.ok) {
          setState({ status: 'dead', kind: d.error || 'bad_link', detail: d.detail, you: d.you })
          return
        }
        teamCode.current = d.team.code
        const server = d.proposal?.fields || {}
        setSaved(server)

        // A local draft is newer than whatever the server last accepted, by
        // definition — it exists because a save did not complete. It wins, and
        // the page says so rather than silently overwriting either one.
        let draft = null
        try { draft = JSON.parse(localStorage.getItem(draftKey(d.team.code)) || 'null') } catch { /* ignore */ }
        setFields(draft && Object.keys(draft).length ? draft : server)
        setState({ status: 'ready', ...d, hadDraft: Boolean(draft && Object.keys(draft).length) })
      } catch {
        if (!cancelled) setState({ status: 'dead', kind: 'offline' })
      }
    })()
    return () => { cancelled = true }
  }, [code, sig, query])

  const edit = useCallback((id, value) => {
    setJustSaved(false)
    setFields((f) => {
      const next = { ...f, [id]: value }
      // Local first, every keystroke. The whole point.
      if (teamCode.current) {
        try { localStorage.setItem(draftKey(teamCode.current), JSON.stringify(next)) } catch { /* full or private mode */ }
      }
      return next
    })
  }, [])

  const dirty = FIELDS.some(({ id }) => (fields[id] || '') !== (saved[id] || ''))

  const save = useCallback(async () => {
    setSaving(true)
    setError(null)
    try {
      const r = await fetch(`/api/team/proposal?${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fields }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok || !d.ok) {
        setSaving(false)
        setError(d.error === 'empty'
          ? 'There is nothing written down yet.'
          : 'That did not save. Nothing has been lost — your answers are still here and still on this device. Try again.')
        return
      }
      setSaved(fields)
      setJustSaved(true)
      setSaving(false)
      setState((s) => ({ ...s, proposal: { ...(s.proposal || {}), version: d.version ?? s.proposal?.version } }))
      // Only now. Clearing the draft on the request rather than the response is
      // how you lose somebody's work to a 500.
      try { localStorage.removeItem(draftKey(teamCode.current)) } catch { /* ignore */ }
    } catch {
      setSaving(false)
      setError('That did not save — you may be offline. Your answers are safe on this device; press Save again when you have signal.')
    }
  }, [fields, query])

  const page = (children) => (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text }}>
      <div style={{ maxWidth: '40rem', margin: '0 auto', padding: '2.5rem 1.25rem 6rem' }}>{children}</div>
    </div>
  )

  if (state.status === 'loading') return page(<p style={{ color: C.dim }}>One moment…</p>)

  // Not being on a team is a STATE, not a failure — it is where every
  // participant starts. It got the same apology page as a broken link in the
  // first version, which told several hundred people that something was wrong
  // when the answer was simply "form your team".
  if (state.status === 'dead' && state.kind === 'no_team') {
    return page(
      <JoinOrCreate
        query={query}
        you={state.you}
        onDone={() => { window.location.reload() }}
      />,
    )
  }

  if (state.status === 'dead') {
    // Each of these is a different problem, so each gets its own remedy. The
    // temptation is one message for all four; the cost of that is a queue at
    // the help desk made of people who could have fixed it themselves.
    const said = {
      bad_link: {
        head: 'That link did not work',
        body: 'It was probably cut in half by the mail app. Open it from the email again, and if it still fails, reply to that email — this is our fault rather than yours.',
      },
      inactive: {
        head: 'This place has been given up',
        body: 'Our records show this registration was withdrawn. If that is wrong, reply to any email from us and we will put it right.',
      },
      no_team: {
        head: 'You are not on a team yet',
        body: 'Once you are on one, this same link will show it. Nothing is wrong with the link — come back to it after you have joined.',
      },
      archived: {
        head: 'This team is no longer in the event',
        body: 'If that is a surprise, reply to any email from us and we will look into it.',
      },
      offline: {
        head: 'Could not reach us',
        body: 'Check your connection and try again in a minute. Nothing you have written has been lost.',
      },
    }[state.kind] || { head: 'That link did not work', body: state.detail || 'Reply to the email you got it from.' }

    return page(
      <>
        <h1 style={{ fontSize: 26, margin: '0 0 10px' }}>{said.head}</h1>
        <p style={{ color: C.dim, lineHeight: 1.6 }}>{said.body}</p>
      </>,
    )
  }

  const { team, you, members, proposal, history, hadDraft, joinCode, full, maxSize } = state
  const placesLeft = Math.max(0, (maxSize || 0) - members.length)

  return page(
    <>
      <h1 style={{ fontSize: 26, margin: '0 0 6px' }}>{team.name}</h1>
      <p style={{ color: C.dim, fontSize: 14, margin: '0 0 4px' }}>
        {team.code} · {members.map((m) => m.name).join(', ')}
      </p>
      <p style={{ color: C.dim, fontSize: 13.5, margin: '0 0 26px' }}>
        Signed in as {you.name}. Anyone on the team can edit this, and every version is kept.
      </p>

      {/* Shown until the team is full, then it stops — a code on screen after
          the last seat is taken is an invitation to a refusal. */}
      {joinCode && !full && (
        <div style={{
          background: C.card, border: `1px solid ${C.line}`,
          borderRadius: 10, padding: '12px 14px', marginBottom: 18,
        }}>
          <p style={{ margin: '0 0 6px', fontSize: 13.5, color: C.dim }}>
            Read this to anyone still joining ({placesLeft}{' '}
            {placesLeft === 1 ? 'place' : 'places'} left):
          </p>
          <p style={{
            margin: 0, fontSize: 25, fontWeight: 700, letterSpacing: '0.16em',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}>
            {joinCode}
          </p>
        </div>
      )}

      {hadDraft && (
        <p style={{
          background: '#fff8e1', color: C.amber, border: `1px solid #f0d9a0`,
          padding: '10px 12px', borderRadius: 8, marginBottom: 18, lineHeight: 1.55,
        }}>
          There were unsent changes saved on this device from last time. They are in the boxes
          below. Nothing has been submitted until you press Save.
        </p>
      )}

      {FIELDS.map(({ id, label, hint }) => (
        <div key={id} style={{ padding: '16px 0', borderTop: `1px solid ${C.line}` }}>
          <label htmlFor={id} style={{ display: 'block', fontWeight: 600, marginBottom: 3 }}>{label}</label>
          <p id={`${id}-hint`} style={{ color: C.dim, fontSize: 13.5, margin: '0 0 8px', lineHeight: 1.5 }}>{hint}</p>
          <textarea
            id={id}
            aria-describedby={`${id}-hint`}
            rows={id === 'links' ? 2 : 4}
            value={fields[id] || ''}
            onChange={(e) => edit(id, e.target.value)}
            style={{
              width: '100%', padding: 12,
              // 16px is not a taste decision: below it, iOS Safari zooms the
              // viewport on focus and the person loses their place in the form.
              fontSize: 16,
              borderRadius: 10, border: `1px solid ${C.line}`,
              background: C.card, color: C.text, fontFamily: 'inherit',
              resize: 'vertical', lineHeight: 1.55,
            }}
          />
        </div>
      ))}

      {error && (
        <p role="alert" style={{
          color: C.bad, background: '#fce8e6', padding: '10px 12px',
          borderRadius: 8, marginTop: 18, lineHeight: 1.55,
        }}>
          {error}
        </p>
      )}

      {/* Sticky, because on a phone the Save button is otherwise six screens
          below the box somebody is typing in, and a save you have to go looking
          for is a save that does not happen.

          The border and the shade above it are not decoration. Without them the
          bar has no edge, so a textarea scrolling underneath reads as the page
          being cut off — the first version looked like a rendering fault. */}
      <div style={{
        position: 'sticky', bottom: 0, background: C.bg,
        padding: '14px 0',
        marginTop: 8,
        borderTop: `1px solid ${C.line}`,
        boxShadow: '0 -10px 16px -8px rgba(23,25,28,0.10)',
      }}>
        <button
          type="button"
          onClick={save}
          style={{
            width: '100%', padding: '15px 18px', fontSize: 16.5, fontWeight: 600,
            borderRadius: 10, border: 'none', cursor: 'pointer',
            background: C.accent, color: '#fff', opacity: saving ? 0.7 : 1,
          }}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>

        {/* The state of the work, always visible, in words rather than a colour.
            aria-live so it is announced instead of only being seen. */}
        <p aria-live="polite" style={{
          textAlign: 'center', fontSize: 13.5, margin: '9px 0 0',
          color: dirty ? C.amber : C.dim,
        }}>
          {dirty
            ? 'Unsaved changes — kept on this device until you press Save.'
            : justSaved
              ? `Saved as version ${proposal?.version ?? 1}.`
              : proposal
                ? `Version ${proposal.version} saved${history?.length > 1 ? ` · ${history.length} versions` : ''}.`
                : 'Nothing submitted yet. You can save as often as you like.'}
        </p>
      </div>
    </>,
  )
}
