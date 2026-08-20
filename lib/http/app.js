// Assembles the app. Import for side effects — each route module registers
// itself with the router.
import './routes/scan.js'
import './routes/ops.js'
import './routes/judge.js'
import './routes/feedback.js'
import './routes/signing.js'
import './routes/roster.js'
import './routes/review.js'
import './routes/team.js'
import './routes/content.js'
import './routes/print.js'

// Before pages.js, and that ordering is the whole mechanism: the router takes
// the FIRST matching route, and pages.js claims `/` for the scanner. In demo
// mode `/` should be the guided tour instead, so these have to register ahead
// of it. A dynamic import with a literal specifier is still traced by the
// bundler, so nothing has to be added to the deployment by hand.
if (process.env.DEMO_MODE) await import('./routes/demo.js')

// pages.js is gone. It served four hand-written HTML files from public/, and
// every one of them is now a route in the web app: the scanner, the operations
// screen, and both feedback screens. public/ went with it.
//
// This registers a FALLBACK rather than a route, so it answers only what no
// exact route claimed — /api/* still 404s as JSON rather than being handed a
// page.
import './spa.js'

export { handle } from './router.js'
