// Assembles the app. Import for side effects — each route module registers
// itself with the router.
import './routes/scan.js'
import './routes/ops.js'
import './routes/judge.js'
import './routes/feedback.js'
import './routes/signing.js'
import './routes/roster.js'
import './routes/review.js'

// Before pages.js, and that ordering is the whole mechanism: the router takes
// the FIRST matching route, and pages.js claims `/` for the scanner. In demo
// mode `/` should be the guided tour instead, so these have to register ahead
// of it. A dynamic import with a literal specifier is still traced by the
// bundler, so nothing has to be added to the deployment by hand.
if (process.env.DEMO_MODE) await import('./routes/demo.js')

import './pages.js'

// Last, and it registers a FALLBACK rather than a route, so ordering does not
// decide who wins a path — pages.js keeps its exact matches and the SPA takes
// everything left over.
import './spa.js'

export { handle } from './router.js'
