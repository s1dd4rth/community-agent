import { Suspense, lazy } from 'react'
import { Routes, Route } from 'react-router-dom'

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

export default function App() {
  return (
    <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>Loading…</div>}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/scan" element={<Scan />} />
        <Route path="/ops" element={<Ops />} />
        <Route path="/checkin" element={<CheckIn />} />
        <Route path="/judge" element={<Judge />} />
        <Route path="/print" element={<Print />} />
        <Route path="/register" element={<Register />} />
        <Route path="/team" element={<Team />} />
        <Route path="/feedback" element={<Feedback />} />
        <Route path="/feedback/summary" element={<FeedbackSummary />} />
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
