// The post-event report: what happened at one event, every figure with the
// number it is out of, every section with the table it was read from.
//
// A figure without its denominator says little ("31 checked in" or "31 of 40"?),
// so a row is `{ label, value, of, note? }` and `of` is never left out. Where a
// denominator genuinely does not exist, `of` is null and `note` says why; the
// Markdown renders that as "(no denominator: <why>)", and the tests fail any row
// that has neither. A number and its denominator are in the same unit (ruling
// P11): passes of passes, addresses of addresses, people of people.
//
// "Registered" means CONFIRMED registrations everywhere (Plan 2 ruling R30):
// pending and waitlisted rows are not counted anywhere in the report.
//
// A section whose feature was off for the event is not queried (its table does
// not exist there) and reads "Not collected (<feature> was off)" rather than a
// zero. Before the event every section still prints, with zeros and their
// denominators.
//
// Names, addresses and comments never appear. Rating comments are counted. The
// figures come from the code that already computes them where there is any
// (ratings.summary, feedback.summary, certificates/eligible, day.attendance),
// so the report cannot disagree with the screens.
import { db } from './db.js'
import { coversAll } from './mail/sends.js'
import { loadConfig } from './config.js'
import { getEvent } from './events.js'
import { listAgendaMs } from './agenda.js'
import { liveMap } from './talks.js'
import { attendance, talksAttended } from './day.js'
import { summary as ratingsSummary } from './ratings.js'
import { summary as feedbackSummary, feedbackKinds } from './feedback.js'
import { eligible } from './certificates/eligible.js'

const CERTIFICATE_KINDS = ['participation', 'volunteer', 'speaker']
const toMs = (v) => (v == null ? null : new Date(v).getTime())
const row = (label, value, of, note) => (note === undefined ? { label, value, of } : { label, value, of, note })
const notCollected = (what) => `Not collected (${what} was off)`

/**
 * The report for one event.
 *
 * @param {string} eventSlug
 * @param {{ event?: object }} [opts] the normalised event (listEvents shape); defaults to the configured one
 * @returns {Promise<{ event: { slug: string, title: string, timezone: string }, sections: { id: string, title: string, source: string, rows: { label: string, value: number|string|null, of: number|null, note?: string }[], note?: string }[] }>}
 */
export async function buildReport(eventSlug, { event } = {}) {
  const ev = event || getEvent(await loadConfig(), eventSlug)
  const on = ev.modules
  const ctx = { slug: eventSlug, event: ev, on, registered: await confirmedCount(eventSlug) }

  const defs = [
    ['registration', 'Registration', 'registrations', on.registration || on.import, 'registration or import', registration],
    ['arrival', 'Arrival', 'checkins', on.checkin, 'checkin', arrival],
    ['talks', 'Talks', 'talk_scans, sessions, session_live', on.talkCheckin, 'talkCheckin', talks],
    ['ratings', 'Ratings', 'talk_ratings', on.ratings, 'ratings', ratings],
    ['missed', 'Missed scans', 'missed_scans', on.missedScans, 'missedScans', missed],
    ['feedback', 'Feedback', 'feedback, mail_sends, checkins', on.feedback, 'feedback', feedback],
    ['certificates', 'Certificates', 'registrations, volunteers, speakers, checkins, talk_scans, mail_sends', on.certificates, 'certificates', certificates],
    ['mail', 'Mail', 'mail_sends, mail_optouts', true, 'mail', mail],
    ['hackathon', 'Hackathon', 'teams, proposals, scores', on.teams, 'teams', hackathon],
  ]
  const sections = []
  for (const [id, title, source, enabled, feature, build] of defs) {
    if (!enabled) { sections.push({ id, title, source, rows: [], note: notCollected(feature) }); continue }
    const built = await build(ctx)
    sections.push({ id, title, source, rows: built.rows, ...(built.note ? { note: built.note } : {}) })
  }
  return { event: { slug: eventSlug, title: ev.title, timezone: ev.timezone }, sections }
}

/** The report as Markdown: one heading per section, one bullet per figure. */
export function toMarkdown(report) {
  const out = [`# Post-event report: ${report.event.title} (${report.event.slug})`, '']
  out.push('Registered means confirmed registrations. Each figure is shown with the number it is out of; names, addresses and comments are left out.', '')
  for (const s of report.sections) {
    out.push(`## ${s.title}`, '', `Source: ${s.source}`, '')
    if (s.note) out.push(s.note, '')
    for (const r of s.rows) {
      const value = r.value ?? (r.of === null ? 'not recorded' : 'none')
      if (r.of === null) out.push(`- ${r.label}: ${value} (no denominator: ${r.note})`)
      else out.push(`- ${r.label}: ${value} of ${r.of}${r.note ? ` (${r.note})` : ''}`)
    }
    if (s.rows.length) out.push('')
  }
  return `${out.join('\n').trimEnd()}\n`
}

async function confirmedCount(slug) {
  const [{ n }] = await db()`select count(*)::int as n from registrations where event_slug = ${slug} and status = 'confirmed'`
  return n
}

// ── registration ────────────────────────────────────────────────────────────
async function registration({ slug, registered }) {
  const sql = db()
  const [all] = await sql`select count(*)::int as n from registrations where event_slug = ${slug}`
  const [addr] = await sql`select count(distinct lower(email))::int as n from registrations where event_slug = ${slug} and status = 'confirmed'`
  const bySource = await sql`
    select source, count(*)::int as n from registrations
    where event_slug = ${slug} and status = 'confirmed' group by source order by source`
  return {
    rows: [
      row('Confirmed registrations', registered, all.n, 'of every registration on file, any status'),
      ...bySource.map((s) => row(`Registered through ${s.source}`, s.n, registered, 'confirmed registrations')),
      row('Distinct addresses', addr.n, registered, 'addresses of confirmed registrations; a buyer with two passes is one address'),
      // The sign-up form shows its suggestion in the browser and stores nothing about it.
      row('Email typos caught at sign-up', null, null, 'typos are not recorded: the form suggests a fix in the browser and no table keeps it'),
    ],
  }
}

// ── arrival ─────────────────────────────────────────────────────────────────
async function arrival({ slug, event, registered }) {
  const sql = db()
  const [door] = await sql`
    select count(*)::int as n from checkins c join registrations r on r.id = c.registration_id
    where c.event_slug = ${slug} and r.event_slug = ${slug} and r.status = 'confirmed'`
  const hours = await sql`
    select extract(hour from c.checked_in_at at time zone ${event.timezone}::text)::int as h, count(*)::int as n
    from checkins c join registrations r on r.id = c.registration_id
    where c.event_slug = ${slug} and r.event_slug = ${slug} and r.status = 'confirmed'
    group by 1 order by 1`
  const pad = (h) => String(h).padStart(2, '0')
  return {
    rows: [
      row('Door check-ins', door.n, registered, 'passes of confirmed registrations'),
      ...(hours.length
        ? hours.map((h) => row(`Arrived ${pad(h.h)}:00 to ${pad(h.h)}:59 (${event.timezone})`, h.n, door.n, 'of door check-ins'))
        : [row('Arrivals by hour', 0, 0, 'no door check-ins yet')]),
    ],
  }
}

// ── talks ───────────────────────────────────────────────────────────────────
// Confirmed passes that checked in to each countable talk. The same count as
// ratings.summary's checked_in (a test holds them equal); kept here because
// summary reads talk_ratings and the talks section must work with ratings off.
async function checkedInBySession(slug) {
  const rows = await db()`
    select s.session_key, count(distinct s.registration_id)::int as n
    from talk_scans s join registrations r on r.id = s.registration_id
    where s.event_slug = ${slug} and s.action = 'in' and s.session_key is not null and r.status = 'confirmed'
    group by s.session_key`
  return new Map(rows.map((r) => [r.session_key, r.n]))
}

async function talks({ slug, on, registered }) {
  const sql = db()
  const { sessions } = await listAgendaMs(slug)
  const countable = sessions.filter((s) => s.countable)
  const ins = await checkedInBySession(slug)
  const pairs = await sql`
    select distinct s.registration_id, s.session_key, s.action
    from talk_scans s join registrations r on r.id = s.registration_id
    where s.event_slug = ${slug} and s.session_key is not null and r.status = 'confirmed'`
  const rows = []
  for (const s of countable) {
    const inIds = new Set(pairs.filter((p) => p.session_key === s.key && p.action === 'in').map((p) => String(p.registration_id)))
    const outs = pairs.filter((p) => p.session_key === s.key && p.action === 'out' && inIds.has(String(p.registration_id))).length
    const n = ins.get(s.key) || 0
    rows.push(row(`${s.title}: checked in`, n, registered, 'passes of confirmed registrations'))
    rows.push(row(`${s.title}: checked out`, outs, n, 'of passes checked in to this talk'))
  }
  if (!countable.length) rows.push(row('Talks on the agenda', 0, 0, 'no countable sessions on the agenda'))

  // People at one talk or more, of those checked in at the door. Only people the
  // door saw are counted, so the figure cannot pass its denominator.
  if (on.checkin) {
    const doorRows = await sql`
      select c.registration_id from checkins c join registrations r on r.id = c.registration_id
      where c.event_slug = ${slug} and r.event_slug = ${slug} and r.status = 'confirmed'`
    const door = new Set(doorRows.map((r) => String(r.registration_id)))
    const scans = await sql`select registration_id, session_key, action, scanned_at from talk_scans where event_slug = ${slug} order by scanned_at, id`
    const by = new Map()
    for (const r of scans) {
      const key = String(r.registration_id)
      if (!door.has(key)) continue
      by.set(key, [...(by.get(key) || []), { session_key: r.session_key, action: r.action, at: toMs(r.scanned_at) }])
    }
    const live = await liveMap(slug)
    let atTalk = 0
    for (const mine of by.values()) if (talksAttended(attendance(mine, sessions, live), sessions).length >= 1) atTalk += 1
    rows.push(row('At one talk or more', atTalk, door.size, 'of those checked in at the door'))
  } else {
    rows.push(row('At one talk or more', null, null, `the door denominator is not collected: ${notCollected('checkin')}`))
  }
  return { rows }
}

// ── ratings ─────────────────────────────────────────────────────────────────
async function ratings({ slug }) {
  const sql = db()
  const rows = []
  let total = 0
  for (const s of await ratingsSummary(slug)) {
    total += s.ratings
    rows.push(row(`${s.title}: ratings`, s.ratings, s.checked_in, 'of passes checked in to this talk'))
    rows.push(row(`${s.title}: mean stars`, s.mean, 5, s.mean === null ? 'no ratings yet' : 'on a scale of 1 to 5'))
    const top = Object.entries(s.tags).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([t, n]) => `${t} ${n}`)
    rows.push(row(`${s.title}: top tags`, top.length ? top.join(', ') : null, s.ratings, 'tag counts, of ratings'))
  }
  const [c] = await sql`
    select count(*)::int as n from talk_ratings t join registrations r on r.id = t.registration_id
    where t.event_slug = ${slug} and r.status = 'confirmed' and t.comment is not null and btrim(t.comment) <> ''`
  rows.push(row('Ratings with a comment', c.n, total, 'comments are counted, not quoted'))
  return { rows }
}

// ── missed scans ────────────────────────────────────────────────────────────
async function missed({ slug }) {
  const [m] = await db()`
    select count(*)::int as reported,
           count(*) filter (where m.decision = 'accepted')::int as accepted,
           count(*) filter (where m.decision = 'declined')::int as declined,
           count(*) filter (where m.decided_at is null)::int as open
    from missed_scans m join registrations r on r.id = m.registration_id
    where m.event_slug = ${slug} and r.status = 'confirmed'`
  return {
    rows: [
      row('Accepted', m.accepted, m.reported, 'of reports'),
      row('Declined', m.declined, m.reported, 'of reports'),
      row('Open', m.open, m.reported, 'of reports'),
    ],
  }
}

// ── feedback ────────────────────────────────────────────────────────────────
async function feedback({ slug, on }) {
  const sql = db()
  const s = await feedbackSummary({ eventSlug: slug })
  // Each figure is out of one in its own unit: addresses of invited addresses
  // (the ledger, with a provider id), passes of passes checked in at the door.
  // A responder nobody mailed, or who never checked in, is outside both.
  const fk = feedbackKinds(slug)
  const invitedRows = await sql`
    select distinct lower(recipient_key) as k from mail_sends
    where (kind = ${fk.exact} or kind like ${fk.pattern} escape '\\') and provider_id is not null`
  const invited = new Set(invitedRows.map((r) => r.k))
  const responders = await sql`
    select lower(g.email) as email, (c.id is not null) as door
    from feedback f join registrations g on f.subject_key = 'reg:' || g.id::text and g.event_slug = f.event_slug
    left join checkins c on c.registration_id = g.id and c.event_slug = f.event_slug
    where f.event_slug = ${slug} and g.status = 'confirmed'`
  const addresses = new Set(responders.filter((r) => invited.has(r.email)).map((r) => r.email))
  const rows = [row('Responding addresses', addresses.size, invited.size, 'of addresses invited by mail; a responder nobody mailed is not counted')]
  if (on.checkin) {
    rows.push(row('Responses from checked-in passes', responders.filter((r) => r.door).length, s.checkedIn, 'passes, of those checked in at the door'))
  } else {
    rows.push(row('Responses from checked-in passes', null, null, `the door denominator is not collected: ${notCollected('checkin')}`))
  }
  if (s.responses > responders.length) rows.push(row('Responses from people without a pass', s.responses - responders.length, s.responses, 'of all responses'))
  return { rows }
}

// ── certificates ────────────────────────────────────────────────────────────
// Per configured kind: the people who qualify, of the people considered for it
// (confirmed registrations, volunteers or speakers), and the addresses a
// certificate email went to, of the addresses that qualify.
async function certificates({ slug, event }) {
  const sql = db()
  const kinds = Object.keys(event.certificates?.kinds || {}).filter((k) => CERTIFICATE_KINDS.includes(k))
  if (!kinds.length) return { rows: [], note: 'No certificate kinds are configured for this event.' }
  const [{ t }] = await sql`select to_regclass('mail_sends')::text as t`
  const rows = []
  for (const kind of kinds) {
    const who = { participation: 'confirmed registrations', volunteer: 'confirmed volunteers', speaker: 'confirmed speakers' }[kind]
    const name = kind[0].toUpperCase() + kind.slice(1)
    let result
    try {
      result = await eligible(slug, kind, { event })
    } catch (e) {
      rows.push(row(`${name}: people who qualify`, null, null, `could not be worked out: ${e.message}`))
      continue
    }
    // Each qualifying address with the passes it qualifies on. An address is
    // "sent" only when its ledger row says every one of them went in an email.
    const held = new Map()
    for (const p of result.people) {
      const k = String(p.email || '').trim().toLowerCase()
      if (k) held.set(k, [...(held.get(k) || []), p.subject])
    }
    const sent = t
      ? await sql`
          select lower(recipient_key) as k, subjects from mail_sends
          where kind = ${`certificate:${slug}:${kind}`} and provider_id is not null`
      : []
    const sentQualifying = sent.filter((s) => held.has(s.k) && coversAll(s, held.get(s.k))).length
    rows.push(row(`${name}: people who qualify`, result.people.length, result.considered, who))
    rows.push(row(`${name}: addresses sent`, sentQualifying, held.size, 'addresses that qualify, counted once every pass they qualify on has been mailed; includes any the send leaves out (a name needing a font, or no valid address)'))
  }
  return { rows }
}

// ── mail ────────────────────────────────────────────────────────────────────
// The ledger kinds that belong to this event: its own sends ("<event>:<template>"),
// the feedback invitations and the certificate emails.
async function mail({ slug }) {
  const sql = db()
  const [{ t }] = await sql`select to_regclass('mail_sends')::text as t`
  const fb = feedbackKinds(slug)
  const own = `${slug}:`
  const cert = `certificate:${slug}:`
  const kinds = t
    ? await sql`
        select kind, count(*)::int as recorded, count(*) filter (where provider_id is not null)::int as sent
        from mail_sends
        where left(kind, ${own.length}) = ${own} or kind = ${fb.exact} or kind like ${fb.pattern} escape '\\' or left(kind, ${cert.length}) = ${cert}
        group by kind order by kind`
    : []
  const [a] = t
    ? await sql`
        select count(distinct lower(recipient_key))::int as addressed,
               count(distinct lower(recipient_key)) filter (where lower(recipient_key) in (select lower(email) from mail_optouts))::int as opted_out
        from mail_sends
        where provider_id is not null
          and (left(kind, ${own.length}) = ${own} or kind = ${fb.exact} or kind like ${fb.pattern} escape '\\' or left(kind, ${cert.length}) = ${cert})`
    : [{ addressed: 0, opted_out: 0 }]
  return {
    rows: [
      ...kinds.map((k) => row(`Sent: ${k.kind}`, k.sent, k.recorded, 'addresses in the ledger for this kind; the rest have no provider id, so were not sent')),
      row('Addressed (any event mail)', a.addressed, null, 'distinct addresses sent at least one; the base for the opt-out row below'),
      row('Opted out of those addressed', a.opted_out, a.addressed, 'addresses, now on the opt-out list'),
    ],
  }
}

// ── hackathon ───────────────────────────────────────────────────────────────
async function hackathon({ slug, on }) {
  const sql = db()
  const [t] = await sql`
    select count(*)::int as total, count(*) filter (where archived_at is null)::int as active
    from teams where event_slug = ${slug} and not is_fixture`
  const rows = [row('Teams (not archived)', t.active, t.total, 'of all teams formed, archived ones included')]
  if (on.proposals) {
    const [p] = await sql`
      select count(distinct p.team_id)::int as n from proposals p join teams t on t.id = p.team_id
      where p.event_slug = ${slug} and not t.is_fixture and t.archived_at is null`
    rows.push(row('Teams with a proposal', p.n, t.active, 'of teams not archived'))
  } else rows.push(row('Teams with a proposal', null, null, notCollected('proposals')))
  if (on.judging) {
    const [j] = await sql`
      select count(distinct sc.team_id)::int as n from scores sc join teams t on t.id = sc.team_id
      where sc.event_slug = ${slug} and not t.is_fixture and t.archived_at is null`
    rows.push(row('Teams judged', j.n, t.active, 'scored by a judge in any round, of teams not archived'))
  } else rows.push(row('Teams judged', null, null, notCollected('judging')))
  return { rows }
}
