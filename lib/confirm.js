// The message somebody gets for registering.
//
// A TRANSACTIONAL SEND, AND THE DIFFERENCE MATTERS. Everything else in this
// platform that reaches a participant is a broadcast: an organiser decides that
// four hundred people should hear something, and AGENTS.md requires a human to
// approve it because the mistake is unrecallable and lands four hundred times.
// This is the opposite shape. One person did one thing, a second ago, and is
// expecting exactly one reply about it. Gating that behind an approval would
// mean nobody is ever told they got in.
//
// So it sends without asking — and everything that makes a broadcast dangerous
// is deliberately absent here. It cannot address anyone but the person who just
// typed their own address. It cannot be triggered in bulk. It carries no list
// and no attachment. Its links are the event's own page, the way out, and the
// person's own door pass — signed for their registration and nobody else's.
//
// WHAT IT WILL NOT DO IS LIE. The mail path is the one place this codebase has
// been burned repeatedly — a sender that printed "9 sent" from a template that
// never inspected a result, when all nine had failed. So this returns what the
// provider actually confirmed, `sent: false` with a reason when it did not
// happen, and never a success it did not observe.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { send } from './mail/index.js'
import { render } from './mail/render.js'
import { unsubscribeUrl } from './unsubscribe.js'
import { loadMailConfig } from './config.js'
import { passUrl } from './checkin.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// Read once. A file read per registration is a read too many on the evening an
// announcement goes out and sixty people sign up in ten minutes.
let template = null
const load = async () => (template ??= await readFile(join(root, 'templates/registration.txt'), 'utf8'))

/** Subject line and body from one file, so both are edited in the same place. */
export function split(raw) {
  const [first, ...rest] = raw.split('\n')
  const m = first.match(/^subject:\s*(.+)$/i)
  if (!m) throw new Error('template: first line must be "subject: ..."')
  return { subject: m[1].trim(), text: rest.join('\n').replace(/^\n+/, '') }
}

const readable = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
})

/**
 * Where the event is, in a sentence, or an honest sentence saying it is not
 * settled yet.
 *
 * The alternative is a line reading "Venue: undefined", or worse, silence —
 * and somebody who is told nothing about where to go assumes they missed it.
 */
export function where(e) {
  const when = e.time ? ` It starts at ${e.time}.` : ''
  if (e.attendance === 'online') return `This one is online. We will send the link before the day.${when}`
  if (e.venue) return `It is at ${e.venue}${e.city ? `, ${e.city}` : ''}.${when}`
  if (e.city) return `It is in ${e.city}. We will confirm the exact venue before the day.${when}`
  return `We will confirm where before the day.${when}`
}

// One QR at the door instead of a name read out over a queue. Optional for the
// person — the line says plainly that their name works just as well — because a
// pass that is required is a pass somebody will be stopped for not having.
function passLine(site, registrationId) {
  const url = registrationId ? passUrl(site.url, registrationId) : null
  return url
    ? `At the door, open this on your phone and we will scan it. Giving your name works just as well.\n${url}`
    : ''
}

/**
 * Confirm one registration.
 *
 * @returns {{sent: boolean, id?: string, reason?: string, skipped?: boolean}}
 *   `sent` is true only when a provider returned an id. Never inferred.
 */
export async function confirmRegistration({ name, email, event, site, registrationId = null }) {
  const { subject, text } = split(await load())
  // The visible line, alongside the header a mail client reads. A person
  // scanning plain text should not have to know List-Unsubscribe exists. When
  // nothing can be signed it says to reply instead — a template that renders
  // "to unsubscribe:" followed by nothing looks like the link was lost in
  // transit.
  const { mail } = await loadMailConfig().catch(() => ({ mail: {} }))
  const leave = unsubscribeUrl(email, mail.siteUrl || site.url)
  const vars = {
    unsubscribe: leave || 'reply to this email and say so',
    // The door pass, when one can be signed. An empty string rather than a
    // missing value: render() refuses a template with a hole in it, and a
    // confirmation must not fail to send because the signing key is unset.
    // Only where the event checks people in at the door: a pass for an event
    // with check-in off is a QR nobody will ever scan.
    pass: event.checkin ? passLine(site, registrationId) : '',
    person: { name },
    site: { name: site.name || '' },
    event: {
      title: event.title,
      when: readable(event.start) + (event.end && event.end !== event.start ? ` to ${readable(event.end)}` : ''),
      where: where(event),
      url: site.url ? `${site.url}/events/${event.slug}` : '',
    },
  }

  const result = await send({
    to: email,
    subject: render(subject, vars),
    // An empty pass line would leave a double gap; close it to one.
    text: render(text, vars).replace(/\n{3,}/g, '\n\n'),
  }, {
    // One person, one event, one confirmation — whatever else happens. The
    // ledger's unique index is what makes that true rather than hoped for, so
    // a retry after a timeout cannot mail somebody twice.
    once: { kind: 'registration-confirmation', key: `${event.slug}:${email.toLowerCase()}` },
    // THEY ASKED FOR THIS, seconds ago, with this address. Somebody who left
    // the announcements list and then registers for a talk has made a new and
    // specific request; refusing to confirm it would mean they sign up and hear
    // nothing. The opt-out still governs everything we decide to send them.
    transactional: true,
  })

  if (result.skipped) return { sent: false, skipped: true, reason: 'already confirmed earlier' }
  return { sent: Boolean(result.id), id: result.id }
}
