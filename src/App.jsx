import { Suspense, lazy } from 'react'
import { Routes, Route } from 'react-router-dom'

// Route-level code splitting. A participant opening the home page should not
// download the organiser's screens, and on venue wifi that difference is
// measured in seconds rather than kilobytes.
const Home = lazy(() => import('./pages/Home.jsx'))
const NotFound = lazy(() => import('./pages/NotFound.jsx'))
const Scan = lazy(() => import('./pages/Scan.jsx'))
const Ops = lazy(() => import('./pages/Ops.jsx'))

export default function App() {
  return (
    <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>Loading…</div>}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/scan" element={<Scan />} />
        <Route path="/ops" element={<Ops />} />
        {/* The two feedback screens are still hand-written HTML in public/,
            served by lib/http/pages.js, and are deliberately NOT claimed here.
            Each moves in the change that replaces it and is deleted from
            public/ at the same time. Claiming a path before the page exists
            takes a working screen off somebody and gives them a blank one. */}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  )
}
