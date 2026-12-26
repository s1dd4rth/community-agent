// Applies the demo's own credentials and the console mail provider when
// DEMO_MODE is on. Imported FIRST by app.js, so it is evaluated before any
// route, config or mail module can read ADMIN_TOKEN, BADGE_SECRET or
// MAIL_PROVIDER. server.mjs does the same for local runs; the Vercel entry
// (api/index.js) never runs server.mjs, so without this a public demo deployed
// with real secrets in its environment would print the real admin token.
// Idempotent, and a no-op when the demo is off (lib/demo.js is not even loaded).
import { demoOn } from '../demo-mode.js'

if (demoOn()) (await import('../demo.js')).applyDemoEnv()
