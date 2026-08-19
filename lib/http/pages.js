// Static pages. Read from disk once at startup, not per request.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { get, html } from './router.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')
const page = (f) => readFileSync(join(dir, f), 'utf8')

// Cached at module load: the scanner is opened by twenty phones in the same
// minute, and a file read per request is a file read too many.
// The scanner moved into the web app. public/scan.html is gone with it: two
// scanners is one too many, and the second would rot while a volunteer somewhere
// used it. The replacement is the same screen the event ran on — 1,877 scans
// across 14 stations — including its offline queue.

// The scanner used to own `/` as well, on the reasoning that a volunteer
// opening the site on a borrowed phone should not have to find it. It does not
// any more: there is a real home page now, and handing a participant the
// staff scanner because they typed the bare domain is worse than the click it
// saved. `/scan` is the address, it is what a station token is pasted into, and
// it is what the printed instructions say.
//
// So `/` falls through — to the demo tour in demo mode, and otherwise to the
// SPA shell in spa.js.
//
// Worth keeping in mind if this is ever revisited: the router takes the first
// exact match, and ES import declarations are hoisted above every statement in
// the module importing them. pages.js is therefore always evaluated before any
// conditional import in app.js can run, so a competing `/` registered from a
// conditionally-loaded module loses silently and looks like it never loaded.

// The ops screen is served without a credential; /api/ops behind it is not.
// The page holds no data of its own — it asks for a token and is useless
// without one — and gating the HTML too would only mean a second login on a
// laptop somebody is trying to leave open on a table.
// The operations screen moved into the web app, and public/ops.html went with
// it. The React version is a conversion of that file rather than of the event
// site's, because this one was already written against the shape /api/ops
// returns — and it carries the denominator reasoning that is the whole point of
// the screen.

// The page every feedback link points at. It had no route until now, which
// meant linkFor() generated URLs that 404 — the sending half written, the
// receiving half never opened. Exactly the shape of the signing bug: both ends
// have to be checked, and only one of them is the one you are looking at.
const feedbackForm = page('feedback.html')
get('/feedback', () => html(feedbackForm))

const feedbackAdmin = page('feedback-admin.html')
get('/feedback/summary', () => html(feedbackAdmin))
