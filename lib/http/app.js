// Assembles the app. Import for side effects — each route module registers
// itself with the router.
import './demo-env.js'
import { demoOn } from '../demo-mode.js'
import './routes/scan.js'
import './routes/ops.js'
import './routes/judge.js'
import './routes/feedback.js'
import './routes/certificate.js'
import './routes/signing.js'
import './routes/roster.js'
import './routes/review.js'
import './routes/team.js'
import './routes/content.js'
import './routes/print.js'
import './routes/dashboard.js'
import './routes/checkin.js'
import './routes/day.js'
import './routes/crew.js'
import './routes/features.js'

// BEFORE spa.js, and the ordering is the mechanism rather than tidiness: the
// reading pages and the app shell are both fallbacks, tried in registration
// order, and the shell claims everything. Imported after it, the archive would
// never be reached and '/' would answer with an empty div.
import './routes/unsubscribe.js'
import './routes/documents.js'

// Before pages.js, and that ordering is the whole mechanism: the router takes
// the FIRST matching route, and pages.js claims `/` for the scanner. In demo
// mode `/` should be the guided tour instead, so these have to register ahead
// of it. A dynamic import with a literal specifier is still traced by the
// bundler, so nothing has to be added to the deployment by hand.
if (demoOn()) await import('./routes/demo.js')

// pages.js is gone. It served four hand-written HTML files from public/, and
// every one of them is now a route in the web app: the scanner, the operations
// screen, and both feedback screens. public/ went with it.
//
// This registers a FALLBACK rather than a route, so it answers only what no
// exact route claimed — /api/* still 404s as JSON rather than being handed a
// page.
import './spa.js'

export { handle } from './router.js'
