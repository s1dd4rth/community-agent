// Assembles the app. Import for side effects — each route module registers
// itself with the router.
import './routes/scan.js'
import './routes/ops.js'
import './routes/judge.js'
import './routes/feedback.js'
import './routes/signing.js'
import './pages.js'
export { handle } from './router.js'
