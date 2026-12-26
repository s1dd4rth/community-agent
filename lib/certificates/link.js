// The signed link a certificate is fetched by.
//
// `/certificate?e=<event>&k=<kind>&u=<subject>&s=<sig>`. The signature covers
// the event, the kind and the subject together, so a link for one event's
// participation certificate opens nothing else. It is the same scoped HMAC the
// feedback and team links use (lib/badges.js); the route (routes/certificate.js)
// still re-checks eligibility on every request, so a signature alone proves
// only that the link was issued by us, never that the person still qualifies.
import { signScoped, verifyScoped } from '../badges.js'

const SCOPE = 'certificate'
const payload = (event, kind, subject) => `${event}|${kind}|${subject}`

/** The link to a person's certificate. Throws if BADGE_SECRET is not set. */
export const certificateUrl = (site, { event, kind, subject }) =>
  `${site.replace(/\/$/, '')}/certificate?e=${encodeURIComponent(event)}&k=${encodeURIComponent(kind)}` +
  `&u=${encodeURIComponent(subject)}&s=${signScoped(SCOPE, payload(event, kind, subject))}`

/** Whether `sig` is the signature certificateUrl() would have made for these three. */
export const verifyCertificate = ({ event, kind, subject }, sig) =>
  Boolean(event && kind && subject) && verifyScoped(SCOPE, payload(event, kind, subject), sig)
