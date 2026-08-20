import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'

// One component for every page an organiser writes.
//
// The site this replaced had a hand-written React component per content page —
// agenda, FAQ, conduct, timeline, team rules — each with its own layout and its
// own bugs. Read together they were three shapes: a list of questions, a list
// of titled sections, and a set of times with things happening at them. Nine
// components was eight too many, and it meant an adopter with a tenth kind of
// page had to write React to publish a paragraph.
//
// PROSE IS NOT MARKUP. Content comes from a config file an organiser edits,
// often at speed, and it is rendered as text — never as HTML. Somebody pasting
// a stray angle bracket into the FAQ should see an angle bracket, and an event
// site that renders arbitrary markup from a config file is one supply-chain
// problem away from being a phishing page. React escapes by default and this
// page keeps it that way: there is no dangerouslySetInnerHTML here, and that is
// the point rather than an oversight.

const C = {
  bg: '#fbfbf9', card: '#fff', line: '#e3e3dd', text: '#17191c', dim: '#5b6069',
  accent: '#26415e', key: '#26415e', meal: '#7a6a3a',
}

const Paras = ({ from, style }) => from.map((p, i) => (
  <p key={i} style={{ margin: i ? '10px 0 0' : 0, lineHeight: 1.65, ...style }}>{p}</p>
))

/** Questions. Open, not accordions — see below. */
const QA = ({ items }) => items.map((item, i) => (
  <div key={i} style={{ padding: '20px 0', borderTop: `1px solid ${C.line}` }}>
    <h2 style={{ fontSize: 17.5, margin: '0 0 8px', lineHeight: 1.4 }}>{item.q}</h2>
    <Paras from={item.a} style={{ color: C.dim }} />
  </div>
))

const Sections = ({ items }) => items.map((item, i) => (
  <div key={i} style={{ padding: '22px 0', borderTop: `1px solid ${C.line}` }}>
    {item.title && <h2 style={{ fontSize: 18.5, margin: '0 0 10px' }}>{item.title}</h2>}
    <Paras from={item.body} style={{ color: C.dim }} />
  </div>
))

const Schedule = ({ items }) => items.map((group, i) => (
  <div key={i} style={{ padding: '22px 0', borderTop: `1px solid ${C.line}` }}>
    {group.label && <h2 style={{ fontSize: 18.5, margin: '0 0 4px' }}>{group.label}</h2>}
    {group.note && <p style={{ color: C.dim, fontSize: 14, margin: '0 0 12px' }}>{group.note}</p>}
    {group.slots.map((s, j) => (
      <div
        key={j}
        style={{
          display: 'flex', gap: 14, padding: '9px 0',
          alignItems: 'baseline', flexWrap: 'wrap',
        }}
      >
        {/* Fixed column and tabular figures so the times form a straight edge.
            A schedule is scanned down the time column, not read across. */}
        <span style={{
          minWidth: 132, color: C.dim, fontSize: 14,
          fontVariantNumeric: 'tabular-nums',
        }}>
          {s.at}
        </span>
        <span style={{ flex: '1 1 12rem' }}>
          <span style={{
            fontWeight: s.kind === 'key' ? 700 : 400,
            color: s.kind === 'meal' ? C.meal : C.text,
          }}>
            {s.title}
          </span>
          {s.detail && (
            <span style={{ display: 'block', color: C.dim, fontSize: 14, marginTop: 2, lineHeight: 1.5 }}>
              {s.detail}
            </span>
          )}
        </span>
      </div>
    ))}
  </div>
))

const BODIES = { qa: QA, sections: Sections, schedule: Schedule }

export default function Content() {
  const { slug } = useParams()
  const [state, setState] = useState({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    ;(async () => {
      try {
        const r = await fetch(`/api/content?slug=${encodeURIComponent(slug)}`)
        const d = await r.json().catch(() => ({}))
        if (cancelled) return
        if (!r.ok || !d.ok) { setState({ status: 'missing' }); return }
        setState({ status: 'ready', page: d.page })
      } catch {
        if (!cancelled) setState({ status: 'offline' })
      }
    })()
    return () => { cancelled = true }
  }, [slug])

  const page = (children) => (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text }}>
      <div style={{ maxWidth: '42rem', margin: '0 auto', padding: '3rem 1.25rem 5rem' }}>{children}</div>
    </div>
  )

  if (state.status === 'loading') return page(<p style={{ color: C.dim }}>One moment…</p>)

  if (state.status === 'offline') {
    return page(
      <>
        <h1 style={{ fontSize: 27, margin: '0 0 10px' }}>Could not load that</h1>
        <p style={{ color: C.dim, lineHeight: 1.65 }}>
          Check your connection and try again in a minute.
        </p>
      </>,
    )
  }

  if (state.status === 'missing') {
    return page(
      <>
        <h1 style={{ fontSize: 27, margin: '0 0 10px' }}>There is no page here</h1>
        <p style={{ color: C.dim, lineHeight: 1.65 }}>
          The link may be out of date, or that page may not have been written yet.
        </p>
      </>,
    )
  }

  const { title, intro, kind, items } = state.page
  const Body = BODIES[kind]

  return page(
    <>
      <h1 style={{ fontSize: 29, margin: '0 0 12px', lineHeight: 1.25 }}>{title}</h1>
      {intro.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <Paras from={intro} style={{ color: C.dim, fontSize: 16.5 }} />
        </div>
      )}
      {/* Everything open, nothing to click.
          The obvious treatment for a long FAQ is an accordion, and it is the
          wrong one here: a collapsed question cannot be found with the phone's
          own find-in-page, cannot be read on the way in without twenty taps,
          and hides exactly the answer somebody is scrolling for. These pages
          are read once, quickly, usually while walking. */}
      {Body ? <Body items={items} /> : null}
    </>,
  )
}
