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
get('/', () => html(scan))

// The ops screen is served without a credential; /api/ops behind it is not.
// The page holds no data of its own — it asks for a token and is useless
// without one — and gating the HTML too would only mean a second login on a
// laptop somebody is trying to leave open on a table.
const ops = page('ops.html')
get('/ops', () => html(ops))
