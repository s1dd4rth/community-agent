import { Suspense, lazy } from 'react'
import { Routes, Route } from 'react-router-dom'
import { SCREENS, screensFor } from '../lib/screens.js'
import { useFeatures } from './lib/events.jsx'

// Route-level code splitting. A participant opening the home page should not
// download the organiser's screens, and on venue wifi that difference is
// measured in seconds rather than kilobytes.
const Home = lazy(() => import('./pages/Home.jsx'))
const NotFound = lazy(() => import('./pages/NotFound.jsx'))
const Scan = lazy(() => import('./pages/Scan.jsx'))
const Ops = lazy(() => import('./pages/Ops.jsx'))
const CheckIn = lazy(() => import('./pages/CheckIn.jsx'))
const Feedback = lazy(() => import('./pages/Feedback.jsx'))
const FeedbackSummary = lazy(() => import('./pages/FeedbackSummary.jsx'))
const Team = lazy(() => import('./pages/Team.jsx'))
const Register = lazy(() => import('./pages/Register.jsx'))
const Content = lazy(() => import('./pages/Content.jsx'))
const Judge = lazy(() => import('./pages/Judge.jsx'))
const Print = lazy(() => import('./pages/Print.jsx'))
const Day = lazy(() => import('./pages/Day.jsx'))
const Crew = lazy(() => import('./pages/Crew.jsx'))

// Each screen, by the path lib/screens.js gates it under.
const SCREEN_PAGES = {
  '/scan': Scan,
  '/ops': Ops,
  '/checkin': CheckIn,
  '/judge': Judge,
  '/print': Print,
  '/register': Register,
  '/team': Team,
  '/feedback': Feedback,
  '/feedback/summary': FeedbackSummary,
  '/day': Day,
  '/crew': Crew,
}

const loading = <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>Loading…</div>

export default function App() {
  // A screen whose feature no event switches on is not in the route table, so
  // its address is the app's not-found page. Unread (null), every screen is
  // offered and the server's own gate answers instead.
  const events = useFeatures()
  if (events === undefined) return loading
  const paths = events === null ? Object.keys(SCREENS) : screensFor(events)
  return (
    <Suspense fallback={loading}>
      <Routes>
        <Route path="/" element={<Home />} />
        {paths.map((path) => {
          const Page = SCREEN_PAGES[path]
          return <Route key={path} path={path} element={<Page />} />
        })}
        {/* Pages an organiser wrote in their config: /agenda, /faq, /conduct.
            Top level, because a participant reads /faq off a poster and should
            not have to type a prefix that exists for the router's convenience.

            Safe next to the fixed routes above because React Router ranks a
            static segment ABOVE a dynamic one — /scan matches Scan, not this,
            whatever order they appear in. Config validation refuses these slugs
            as well, so an organiser who tries to claim one is told rather than
            left wondering why their page never appears. There is a test for
            both halves, because "the router ranks it correctly" is exactly the
            kind of thing that is true until a version bump. */}
        <Route path="/:slug" element={<Content />} />

        {/* Anything unmatched falls through to the app's own not-found page
            rather than the server's, which is a better answer for somebody
            following a link. */}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  )
}
