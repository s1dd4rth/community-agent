import { useEffect, useState } from 'react'
import { useSearchParams, useLocation } from 'react-router-dom'
import { eventsWith } from '../../lib/screens.js'
import { loadFeatures } from './features.js'

// Which events exist, which features each switches on, and — for a screen that
// serves one feature — which event it is about.
//
// One deployment runs many events. A screen with exactly one event that can use
// it says nothing and gets on with it, which is the whole experience of a
// deployment running one hackathon. With several, it asks, once, and carries
// the answer as ?event=<slug> in the address — so a refresh, a bookmark or a
// link sent to another volunteer opens the same event's screen.

// Fetched once per page load and shared: every screen asks the same question.
// See ./features.js for the deadline and why a failure is not kept.
export { loadFeatures }

/**
 * The events list, `undefined` while loading, `null` if it could not be read.
 * Asked again on each navigation while it is null, so one failed request does
 * not leave the app on its fallback for the rest of the day.
 */
export function useFeatures() {
  const [events, setEvents] = useState(undefined)
  const { pathname } = useLocation()
  const retry = events === null ? pathname : null
  useEffect(() => {
    let live = true
    loadFeatures().then((e) => live && setEvents(e))
    return () => { live = false }
  }, [retry])
  return events
}

/** `path` with ?event=<slug> added, or unchanged when there is no slug. */
export const withEvent = (path, slug) =>
  (slug ? `${path}${path.includes('?') ? '&' : '?'}event=${encodeURIComponent(slug)}` : path)

/**
 * The event this screen is for.
 *
 * @returns {{ status: 'loading' } | { status: 'ready', slug: string | null } | { status: 'choose', eligible: object[], choose: (slug: string) => void }}
 */
export function useEventFor(feature) {
  const events = useFeatures()
  const [params, setParams] = useSearchParams()
  const asked = params.get('event')
  if (events === undefined) return { status: 'loading' }
  // Could not ask: send whatever the address says and let the server decide.
  if (events === null) return { status: 'ready', slug: asked }
  const eligible = eventsWith(events, feature)
  if (asked && eligible.some((e) => e.slug === asked)) return { status: 'ready', slug: asked }
  if (!asked && eligible.length === 1) return { status: 'ready', slug: eligible[0].slug }
  return {
    status: 'choose',
    eligible,
    choose: (slug) => {
      const next = new URLSearchParams(params)
      next.set('event', slug)
      setParams(next, { replace: true })
    },
  }
}

const THEMES = {
  dark: { bg: '#0f1115', card: '#1a1d24', line: '#2a2f3a', text: '#f5f7fa', dim: '#9aa0a6' },
  light: { bg: '#fbfbf9', card: '#fff', line: '#e3e3dd', text: '#17191c', dim: '#5b6069' },
}

/** The question, asked plainly: a list of the events that can use this screen. */
export function EventChooser({ title, eligible, onChoose, theme = 'dark' }) {
  const C = THEMES[theme] || THEMES.dark
  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 24 }}>
      <div style={{ maxWidth: 420, margin: '10vh auto' }}>
        <h1 style={{ fontSize: 22, margin: '0 0 4px', color: C.text }}>{title}</h1>
        {eligible.length ? (
          <>
            <p style={{ color: C.dim, fontSize: 13.5, margin: '0 0 18px' }}>Which event?</p>
            {eligible.map((e) => (
              <button
                key={e.slug}
                type="button"
                onClick={() => onChoose(e.slug)}
                style={{
                  display: 'block', width: '100%', textAlign: 'left', padding: '13px 14px',
                  borderRadius: 10, border: `1px solid ${C.line}`, background: C.card,
                  color: C.text, fontSize: 16, marginBottom: 10, cursor: 'pointer',
                }}
              >
                {e.title || e.slug}
                <span style={{ display: 'block', color: C.dim, fontSize: 13 }}>{e.slug}</span>
              </button>
            ))}
          </>
        ) : (
          <p style={{ color: C.dim, fontSize: 13.5 }}>No event has this switched on.</p>
        )}
      </div>
    </div>
  )
}

/**
 * Wraps a screen so it renders only once its event is known, and receives it
 * as the `event` prop (a slug, or null when the server is left to decide).
 */
export function forEvent(Page, feature, title, theme) {
  return function EventScreen(props) {
    const pick = useEventFor(feature)
    if (pick.status === 'loading') {
      return <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>Loading…</div>
    }
    if (pick.status === 'choose') {
      return <EventChooser title={title} eligible={pick.eligible} onChoose={pick.choose} theme={theme} />
    }
    return <Page {...props} event={pick.slug} />
  }
}
