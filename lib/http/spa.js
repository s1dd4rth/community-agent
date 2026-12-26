// Serves the built single-page app.
//
// The SPA answers `/` and every client-side path that no server route claims.
// It does NOT claim the operational screens: `/scan`, `/ops` and `/feedback`
// are still hand-written HTML registered by pages.js, and because the router
// takes the first exact match they keep winning. Each moves into the app in the
// phase that replaces it. Taking a working scanner off a volunteer and handing
// them a blank screen is not an acceptable intermediate state.
//
// Reads from disk once, at boot, for the same reason pages.js does: a file read
// per request is a file read too many when twenty phones open the same page in
// the same minute.
import { readFileSync, existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, normalize } from 'node:path'
import { fallback, html, json } from './router.js'
import { loadSiteConfig } from '../config.js'
import { enabledNow } from '../events.js'
import { SCREENS } from '../screens.js'
import { buildId } from '../build-id.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dist = join(root, 'dist')
const indexPath = join(dist, 'index.html')

// Absent until somebody runs `npm run build`, which is a completely ordinary
// state: the test suite never builds, and neither does anyone working on the
// API alone. So this is a condition to report, not an error to throw.
const built = existsSync(indexPath)
// The build id goes into the shell so the page knows which build it came from, and an API reply
// from a newer one (x-build) tells it to reload. See src/lib/buildCheck.js.
const shell = built ? readFileSync(indexPath, 'utf8').replace('</head>', `<meta name="x-build" content="${buildId()}"></head>`) : null

const TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
}
const typeOf = (p) => TYPES[p.slice(p.lastIndexOf('.'))] || 'application/octet-stream'

// Vite fingerprints every asset filename, so a served asset can be cached for
// a year and a rebuild changes the name. index.html must never be, or a
// returning visitor gets a shell pointing at chunks that no longer exist.
const IMMUTABLE = 'public, max-age=31536000, immutable'

/**
 * True when `p` stays inside dist.
 *
 * Path traversal is the whole reason this function exists: a request for
 * /assets/../../.env resolves outside dist and would happily be read and
 * returned. Normalising and then checking the prefix is the check.
 */
function insideDist(p) {
  const resolved = normalize(join(dist, p))
  return resolved.startsWith(dist + '/') && existsSync(resolved) && statSync(resolved).isFile()
}

// What each screen is called, for the tab and the history list.
//
// THE SHELL'S OWN TITLE IS THE PLATFORM'S NAME, because index.html is built
// once and shared by every deployment. Left alone, every screen sat in the tab
// as "community-agent", which is the name of the software rather than of anything
// the person reading it runs. So the server writes the real one in on the way
// out: the screen, then whose it is.
const SCREEN_TITLES = {
  '/scan': 'Scanner',
  '/ops': 'Ops',
  '/checkin': 'Check-in',
  '/judge': 'Judging',
  '/print': 'Print',
  '/register': 'Register',
  '/team': 'Your team',
  '/feedback': 'Feedback',
  '/feedback/summary': 'Feedback summary',
}

const escapeHtml = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// The community's name — the app's screens serve every event it runs — and
// the shell's own default if there is none. Read once, since it cannot change
// without a deploy.
let owner
async function ownerName() {
  if (owner === undefined) {
    const cfg = await loadSiteConfig()
    owner = cfg?.site?.name || null
  }
  return owner
}

async function titled(path) {
  const name = await ownerName()
  if (!name) return shell
  const screen = SCREEN_TITLES[path] || null
  const title = screen ? `${screen} · ${name}` : name
  return shell.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
}

export const _resetTitleForTests = () => { owner = undefined }

fallback(async (request, url, path) => {
  if (request.method !== 'GET') return null
  // An unknown API path is a 404 in JSON, not an HTML page. A caller with a
  // typo in an endpoint should be told that, not handed a document to parse.
  if (path.startsWith('/api/')) return null

  // A screen whose feature no event switches on does not exist. On a site,
  // documents.js has already answered this with the site around it; this is
  // the deployment with no site block, where the shell is all there is.
  if (SCREENS[path] && !await enabledNow(SCREENS[path])) {
    return built ? html(await titled('/'), 404) : json({ ok: false, error: 'not_found' }, 404)
  }

  if (!built) {
    // Say what is missing and how to fix it. The alternative — a bare 404 — is
    // indistinguishable from a routing mistake, and this has one obvious cause.
    return json({
      ok: false,
      error: 'not_built',
      detail: 'No dist/ found. Run `npm run build`, or use the API and the pages under /scan, /ops and /feedback.',
    }, 501)
  }

  // A real file: hashed asset, favicon, anything the build emitted.
  if (path !== '/' && insideDist(path)) {
    const file = join(dist, path)
    return new Response(readFileSync(file), {
      headers: {
        'content-type': typeOf(path),
        // Only the fingerprinted assets are safe to pin.
        ...(path.startsWith('/assets/') ? { 'cache-control': IMMUTABLE } : {}),
      },
    })
  }

  // Anything else is a client-side route: hand back the shell and let the
  // router in the browser decide, including for paths that turn out not to
  // exist — the app's own not-found page is a better answer than the server's.
  return html(await titled(path))
})

export const isBuilt = () => built
