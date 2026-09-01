// Leaving the list.
//
// A GET DOES NOT UNSUBSCRIBE ANYBODY, and this is the whole design.
// Corporate mail gateways, spam filters and link previewers fetch every URL in
// every message before a human sees it. If a GET here removed somebody, those
// scanners would quietly unsubscribe people who never clicked anything — and
// nobody would find out until somebody asked why they had stopped hearing from
// us. So a GET shows a page with a button, and the button POSTs.
//
// THE ONE EXCEPTION IS RFC 8058 ONE-CLICK, which is a POST by definition. That
// is the button Gmail and Apple Mail put at the top of a message, it is sent
// only when a person presses it, and honouring it instantly is the entire
// point: the alternative that person has is the spam button.
//
// NOTHING ON THIS PAGE REACHES A THIRD PARTY. The address is in the URL, so the
// page is noindex, sends no referrer, and carries no analytics script. Somebody
// leaving a mailing list should not have that fact measured.
import { get, post } from '../router.js'
import { verifyUnsubscribe } from '../../unsubscribe.js'
import { optOut } from '../../optouts.js'
import { loadSiteConfig } from '../../config.js'

const page = (title, body) => new Response(
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style>
  :root{color-scheme:light}
  body{margin:0;background:#fff;color:#000;
    font:400 17px/1.6 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  main{max-width:34rem;margin:0 auto;padding:4rem 1.5rem}
  h1{font-size:1.6rem;letter-spacing:-.02em;margin:0 0 1rem}
  p{color:rgb(0 0 0 / .62);margin:0 0 1.25rem}
  strong{color:#000}
  button{font:inherit;font-weight:500;background:#000;color:#fff;border:0;
    border-radius:999px;padding:.7rem 1.6rem;cursor:pointer}
  button:active{transform:scale(.98)}
  a{color:inherit}
</style>
</head>
<body><main>${body}</main></body>
</html>`,
  {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-robots-tag': 'noindex',
      // NOT STORED ANYWHERE ON THE WAY HERE. This page carries the person's
      // address in its body and in the URL that reached it, and a 200 HTML
      // response is exactly what a shared proxy or a corporate gateway will
      // keep a copy of. noindex keeps it out of a search engine and
      // no-referrer keeps the address off the next site; neither says anything
      // about the cache in between, which is the one that ends up holding "who
      // unsubscribed" in a file somebody else can read.
      'cache-control': 'no-store, max-age=0',
    },
  },
)

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const badLink = () => page('Link not recognised', `
<h1>That link did not work</h1>
<p>It may have been cut in half by a mail client, or it may be from a message so
old that our signing key has changed since.</p>
<p>Either way you do not have to fight with it: reply to any email from us
saying "unsubscribe" and a person will take you off the list.</p>`)

// The community's own name, not this one's. A platform that ships somebody
// else's community name in its unsubscribe page is a platform nobody can
// deploy without editing it first.
let siteName = null
const named = async () => (siteName ??= await loadSiteConfig()
  .then((c) => c?.site?.name || 'us').catch(() => 'us'))

const done = (who, name) => page('Unsubscribed', `
<h1>Done</h1>
<p><strong>${esc(who)}</strong> will not receive any more announcements from
${esc(name)}.</p>
<p>You will still get a confirmation if you register for something yourself,
because that is a reply to a thing you did rather than a message we decided to
send you.</p>
<p><a href="/">Back to the site</a></p>`)

get('/unsubscribe', async (_req, url) => {
  const who = verifyUnsubscribe({ e: url.searchParams.get('e'), s: url.searchParams.get('s') })
  if (!who) return badLink()
  // A button, not an action. See the header: a scanner following this link must
  // not be able to remove anybody.
  return page('Unsubscribe', `
<h1>Leave the list?</h1>
<p>This will stop announcements to <strong>${esc(who)}</strong>.</p>
<form method="post" action="/unsubscribe?e=${esc(url.searchParams.get('e'))}&s=${esc(url.searchParams.get('s'))}">
<button type="submit">Unsubscribe</button>
</form>
<p style="margin-top:1.5rem;font-size:.9rem">Nothing happens until you press it.</p>`)
})

post('/unsubscribe', async (req, url) => {
  const who = verifyUnsubscribe({ e: url.searchParams.get('e'), s: url.searchParams.get('s') })
  if (!who) return badLink()

  // Whether a person pressed the button on our page or their mail client sent
  // the one-click POST, the outcome is identical and immediate. Recording which
  // it was costs nothing and answers "is the header actually working".
  const body = await req.text().catch(() => '')
  const oneClick = /List-Unsubscribe=One-Click/i.test(body)
  await optOut(who, { source: oneClick ? 'one-click' : 'link', note: 'unsubscribed from an email' })

  // A mail client doing one-click wants a bare 200 and will not render HTML.
  if (oneClick) {
    return new Response('OK', {
      status: 200,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store, max-age=0' },
    })
  }
  return done(who, await named())
})
