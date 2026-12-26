// Stable identifiers for people and teams.
//
// Sequential and zero-padded, because they are read aloud at a help desk and
// typed into a scanner by a volunteer at arm's length. A UUID is correct and
// unusable; T4G-0042 can be said across a room.
//
// Never reused, never renumbered. A participant code is printed on a badge and
// every scan keys off it, so it has to survive team changes, merges and
// corrections. Its predecessor learned this by keying scans off a participants
// row id, then discovering the sync deleted and recreated rows during a
// duplicate merge.
import { randomInt } from 'node:crypto'
import { db } from './db.js'

const pad = (n, w = 4) => String(n).padStart(w, '0')

// ── codes people say out loud ───────────────────────────────────────────────
//
// Judge codes and team join codes are both read across a noisy hall to somebody
// typing them on a phone. 0/O and 1/I/L are the entire reason such a code gets
// typed wrong, and a wrong code sends two people to the help desk to work out
// whose fault it was. U is out as well: it is heard as "you" mid-sentence, and
// it lets a random generator spell things nobody wants printed on a badge.
//
// This lived in judging.js and was about to live in teams.js too. One alphabet,
// because the moment there are two, one of them quietly gains an O.
export const SPOKEN_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * A random code of `n` characters from that alphabet.
 *
 * randomInt, not Math.random. Every caller of this is minting a CREDENTIAL — a
 * judge code submits scorecards, a join code puts somebody on a team — and
 * Math.random is a predictable PRNG whose internal state can be recovered from
 * a handful of outputs. It is the correct tool for picking a placeholder and
 * the wrong one for anything a person could gain by guessing.
 */
export const spokenCode = (n) =>
  Array.from({ length: n }, () => SPOKEN_ALPHABET[randomInt(SPOKEN_ALPHABET.length)]).join('')

// Numbered across EVERY event, on purpose. A participant code is what a badge,
// a team link and a feedback link are signed over, and the signature says
// nothing about which event — so two people holding the same code at two
// events would each hold a link that verifies for the other. The database
// allows the same code once per event (an import from elsewhere may bring its
// own); the platform never mints one twice.
export async function nextParticipantCode(prefix) {
  const sql = db()
  const [{ max }] = await sql`
    select coalesce(max(nullif(regexp_replace(code, '^.*-', ''), '')::int), 0) max
    from participants where code ~ ${'^' + prefix + '-[0-9]+$'}`
  return `${prefix}-${pad(max + 1)}`
}

// Numbered per event: a team code is read off a table card inside one event,
// and every event's first team is TEAM-001.
export async function nextTeamCode(prefix = 'TEAM', eventSlug = '') {
  const sql = db()
  const [{ max }] = await sql`
    select coalesce(max(nullif(regexp_replace(code, '^.*-', ''), '')::int), 0) max
    from teams where event_slug = ${eventSlug} and code ~ ${'^' + prefix + '-[0-9]+$'}`
  return `${prefix}-${pad(max + 1, 3)}`
}
