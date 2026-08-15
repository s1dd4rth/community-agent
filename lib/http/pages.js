// Static pages. Read from disk once at startup, not per request.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { get, html } from './router.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')
const page = (f) => readFileSync(join(dir, f), 'utf8')

// Cached at module load: the scanner is opened by twenty phones in the same
// minute, and a file read per request is a file read too many.
const scan = page('scan.html')
get('/scan', () => html(scan))

// The scanner is the front door of a live event, so it owns `/` — a volunteer
// opening the site on a borrowed phone should not have to find it.
//
// Except in demo mode, where `/` is the guided tour. This has to be decided
// HERE rather than by registering a competing route in demo.js: the router
// takes the first match, ES import declarations are hoisted above every
// statement in the module that imports them, and pages.js is therefore always
// evaluated before any conditional import can run. Registering `/` twice loses
// silently and looks like the demo route was never loaded at all.
if (!process.env.DEMO_MODE) get('/', () => html(scan))

// The ops screen is served without a credential; /api/ops behind it is not.
// The page holds no data of its own — it asks for a token and is useless
// without one — and gating the HTML too would only mean a second login on a
// laptop somebody is trying to leave open on a table.
const ops = page('ops.html')
get('/ops', () => html(ops))

// The page every feedback link points at. It had no route until now, which
// meant linkFor() generated URLs that 404 — the sending half written, the
// receiving half never opened. Exactly the shape of the signing bug: both ends
// have to be checked, and only one of them is the one you are looking at.
const feedbackForm = page('feedback.html')
get('/feedback', () => html(feedbackForm))

const feedbackAdmin = page('feedback-admin.html')
get('/feedback/summary', () => html(feedbackAdmin))
