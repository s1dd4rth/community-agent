import { Suspense, lazy } from 'react'
import { Routes, Route } from 'react-router-dom'

// Route-level code splitting. A participant opening the home page should not
// download the organiser's screens, and on venue wifi that difference is
// measured in seconds rather than kilobytes.
const Home = lazy(() => import('./pages/Home.jsx'))
const NotFound = lazy(() => import('./pages/NotFound.jsx'))
const Scan = lazy(() => import('./pages/Scan.jsx'))
const Ops = lazy(() => import('./pages/Ops.jsx'))
const Feedback = lazy(() => import('./pages/Feedback.jsx'))
const FeedbackSummary = lazy(() => import('./pages/FeedbackSummary.jsx'))
const Team = lazy(() => import('./pages/Team.jsx'))
const Register = lazy(() => import('./pages/Register.jsx'))

export default function App() {
  return (
    <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>Loading…</div>}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/scan" element={<Scan />} />
        <Route path="/ops" element={<Ops />} />
        <Route path="/register" element={<Register />} />
        <Route path="/team" element={<Team />} />
        <Route path="/feedback" element={<Feedback />} />
        <Route path="/feedback/summary" element={<FeedbackSummary />} />
        {/* public/ is empty now: every screen lives here. Anything unmatched
            falls through to the app's own not-found page rather than the
            server's, which is a better answer for somebody following a link. */}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  )
}
