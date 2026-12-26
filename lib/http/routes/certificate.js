// A certificate, rendered when asked for.
//
// Public: the signed link is the credential (lib/certificates/link.js). Every
// way of not being allowed answers the one 404 body of a page that was never
// there — bad signature, unknown event, certificates off for that event, or a
// person who does not qualify NOW. Eligibility is re-checked on every request,
// so a correction to the attendance data takes the certificate away too.
//
// A name the PDF font cannot draw is a 404 as well: better no certificate than
// a blank one. The send command's dry run lists those people (NeedsFont).
// A configured asset missing from disk is the same 404, logged with its config key.
import { get, json } from '../router.js'
import { loadConfig } from '../../config.js'
import { listEvents } from '../../events.js'
import { verifyCertificate } from '../../certificates/link.js'
import { isEligible } from '../../certificates/eligible.js'
import { renderCertificate, certificateDate, NeedsFont, AssetMissing } from '../../certificates/pdf.js'

const notFound = () => json({ ok: false, error: 'not_found' }, 404)

get('/certificate', async (_req, url) => {
  const q = (k) => (url.searchParams.get(k) || '').trim()
  const event = q('e')
  const kind = q('k')
  const subject = q('u')
  if (!verifyCertificate({ event, kind, subject }, q('s'))) return notFound()
  const ev = listEvents(await loadConfig()).find((e) => e.slug === event)
  if (!ev?.modules.certificates || !ev.certificates?.kinds?.[kind]) return notFound()
  const person = await isEligible(event, kind, subject, { event: ev })
  if (!person) return notFound()
  let pdf
  try {
    pdf = await renderCertificate({
      kind, name: person.name, eventTitle: ev.title, date: certificateDate(ev),
      talks: person.facts.talks ?? 0, config: ev.certificates,
    })
  } catch (e) {
    if (e instanceof NeedsFont) return notFound()
    // A font, background or signature that is not on disk (on Vercel: not under
    // assets/): the shared 404, and the config key in the log for whoever looks.
    if (e instanceof AssetMissing) {
      console.error(`certificate: ${e.message}`)
      return notFound()
    }
    throw e
  }
  return new Response(pdf, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="${event}-${kind}.pdf"`,
      'cache-control': 'private, no-store',
    },
  })
}, { feature: 'certificates' })
