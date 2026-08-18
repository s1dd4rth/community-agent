import { Suspense, lazy } from 'react'
import { Routes, Route } from 'react-router-dom'

// Route-level code splitting. A participant opening the home page should not
// download the organiser's screens, and on venue wifi that difference is
// measured in seconds rather than kilobytes.
const Home = lazy(() => import('./pages/Home.jsx'))
const NotFound = lazy(() => import('./pages/NotFound.jsx'))

export default function App() {
  return (
    <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>Loading…</div>}>
      <Routes>
        <Route path="/" element={<Home />} />
        {/* The operational screens — /scan, /ops, /feedback — are still served
            by lib/http/pages.js as hand-written HTML and are deliberately NOT
            claimed here. Each moves into this app in the phase that replaces
            it, and is deleted from public/ at the same time. Claiming the path
            before the page exists would take a working scanner off a volunteer
            and give them a blank screen. */}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  )
}
