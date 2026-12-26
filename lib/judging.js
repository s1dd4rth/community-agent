// Scorecards, normalisation, awards.
//
// Three things this module does that its predecessor did not, each learned on
// the day:
//
//   IT RESOLVES DUPLICATE WINNERS. The old awards() ranked each category
//   independently and merely FLAGGED when one team topped several. With a
//   single judge giving one team straight fives, that team won every category
//   in its track — so four teams would have collected twelve awards, against a
//   briefing that promised "three different teams for three different things".
//
//   IT REPORTS COVERAGE. Of 198 cards, one judge wrote 67 and three judges
//   wrote one each; twenty-three teams were scored by one person, and six of
//   the twelve winners came from that group. None of that was visible until
//   somebody went looking.
//
//   IT CHECKS THE PANEL IS POSSIBLE BEFORE THE EXPO. 111 teams, 7 judges and a
//   120-minute window is 3.8 minutes per team at two judges each. That was
//   discovered at 5 PM, after judging.
import { db } from './db.js'
import { loadConfig } from './config.js'
import { viewFor, requireEventSlug } from './events.js'
import { spokenCode } from './codes.js'

// Codes are read aloud across a hall — see codes.js for the alphabet and for
// why this no longer uses Math.random.
//
// It used to. A judge code is the credential that submits scorecards, and
// Math.random is a predictable PRNG: its state is recoverable from a few
// outputs, so given a couple of codes the rest of the panel's are guessable.
// The `randomBytes` import sat directly above it, unused, which says somebody
// had already seen this and been interrupted. It was found by a linter added
// after an unrelated bug.
//
// Codes already issued keep working: they are compared against what is stored,
// not regenerated.
export const newJudgeCode = (prefix = 'JDG') => `${prefix}${spokenCode(2)}-${spokenCode(4)}`

export async function addJudge(name, { email = null, panel = null, prefix = 'JDG', eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  // Warn rather than refuse: on the morning of an event somebody will be added
  // from the door with no address to hand, and blocking that would be worse.
  // But an unreachable judge cannot be thanked afterwards, or asked where the
  // rubric failed them — which is the most useful feedback anybody gives.
  if (!email) console.warn(`judge "${name}" added with no email — you will not be able to reach them after the event`)
  const [j] = await sql`insert into judges (event_slug, token, name, email, panel)
    values (${eventSlug}, ${newJudgeCode(prefix)}, ${name}, ${email}, ${panel})
    returning id, token, name, email, panel, event_slug`
  return j
}

/** Judges who scored, with a way to reach them. For the thank-you afterwards. */
export async function judgesToThank(round = 'expo', { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  return sql`
    select j.name, j.email, count(s.id)::int cards, count(distinct s.team_id)::int teams,
           min(s.created_at) as started, max(s.updated_at) as finished
    from judges j join scores s on s.judge_id = j.id and s.round = ${round}
      and s.event_slug = ${eventSlug}
    group by j.name, j.email order by cards desc`
}

export async function judgeFromToken(token) {
  const sql = db()
  // By token alone: a code is unique everywhere, and the judge it names carries
  // the event it was issued for.
  const [j] = await sql`select id, name, panel, active, event_slug from judges where token = ${token} limit 1`
  return j?.active ? j : null
}

export function validateCard(values, dimensions) {
  const clean = {}
  for (const d of dimensions) {
    const v = values?.[d.id]
    if (v === undefined || v === null) return { error: `missing score for "${d.label}"` }
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1 || n > 5) return { error: `"${d.label}" must be a whole number from 1 to 5` }
    clean[d.id] = n
  }
  return { values: clean }
}

export const weightedTotal = (values, dimensions) =>
  dimensions.reduce((sum, d) => sum + (values[d.id] || 0) * d.weight, 0)

export async function submitScore(judge, { teamCode, round, values, notes = null, eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  // A judge issued for one event scores only there. '' is a judge from before
  // events existed: refused until re-issued or backfilled, never every event's.
  if (judge?.event_slug === '') return { ok: false, error: 'credential_needs_event' }
  if (judge?.event_slug && judge.event_slug !== eventSlug) return { ok: false, error: 'wrong_event' }
  const config = viewFor(await loadConfig(), eventSlug, 'judging')
  const dims = config.rubric.dimensions
  const v = validateCard(values, dims)
  if (v.error) return { ok: false, error: v.error }

  const [t] = await sql`select id, code, name, status, archived_at from teams
                        where event_slug = ${eventSlug} and code = ${teamCode}`
  if (!t) return { ok: false, error: 'unknown_team' }
  // Printed table cards outlive the teams that left. A judge scanning one on an
  // abandoned desk would otherwise store a real card for a team that is not
  // there — and the leaderboard builds from scores, so it would surface as a
  // genuine result.
  if (t.archived_at) return { ok: false, error: 'team_withdrawn', team: t.name }

  const [row] = await sql`
    insert into scores (event_slug, team_id, judge_id, round, values, notes)
    values (${eventSlug}, ${t.id}, ${judge.id}, ${round}, ${JSON.stringify(v.values)}, ${notes})
    on conflict (team_id, judge_id, round)
      do update set values = excluded.values, notes = excluded.notes, updated_at = now()
    returning id, updated_at`
  return { ok: true, id: row.id, total: weightedTotal(v.values, dims) }
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const stdev = (xs) => {
  if (xs.length < 2) return 0
  const m = mean(xs)
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)))
}

// Below this a judge's spread is not meaningful, so we centre on the round mean
// instead of their own. A judge with two cards has no distribution to speak of.
const MIN_CARDS_TO_NORMALISE = 5

/**
 * The leaderboard, normalised per judge.
 *
 * A harsh marker and a generous one are corrected against their own spread, so
 * a team is not punished for which judge happened to reach their table. This is
 * also exactly why judges must not share a code: two people behind one judge_id
 * merge into one distribution and the correction quietly stops working.
 */
export async function leaderboard(round = 'expo', { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const config = viewFor(await loadConfig(), eventSlug, 'judging')
  const dims = config.rubric.dimensions

  const rows = await sql`
    select s.team_id, s.judge_id, s.values, j.name as judge_name,
           t.code as team_code, t.name as team_name, t.track
    from scores s
    join judges j on j.id = s.judge_id
    join teams t on t.id = s.team_id
    where s.event_slug = ${eventSlug} and t.event_slug = ${eventSlug}
      and s.round = ${round} and t.archived_at is null`

  const byJudge = new Map()
  for (const r of rows) {
    r.raw = weightedTotal(r.values, dims)
    if (!byJudge.has(r.judge_id)) byJudge.set(r.judge_id, [])
    byJudge.get(r.judge_id).push(r)
  }
  const roundMean = mean(rows.map((r) => r.raw))
  const roundSd = stdev(rows.map((r) => r.raw)) || 1

  for (const [, cards] of byJudge) {
    const totals = cards.map((c) => c.raw)
    const enough = cards.length >= MIN_CARDS_TO_NORMALISE
    const m = enough ? mean(totals) : roundMean
    const sd = enough ? (stdev(totals) || roundSd) : roundSd
    for (const c of cards) {
      c.z = (c.raw - m) / sd
      c.normalised = roundMean + c.z * roundSd
      c.fullyNormalised = enough
    }
  }

  const byTeam = new Map()
  for (const r of rows) {
    if (!byTeam.has(r.team_id)) {
      byTeam.set(r.team_id, {
        team_code: r.team_code, team_name: r.team_name, track: r.track,
        cards: [], judgeNames: [],
      })
    }
    const t = byTeam.get(r.team_id)
    t.cards.push(r)
    t.judgeNames.push(r.judge_name)
  }

  const teams = [...byTeam.values()].map((t) => {
    const dimensions = {}
    for (const d of dims) dimensions[d.id] = mean(t.cards.map((c) => c.values[d.id] || 0))
    return {
      team_code: t.team_code, team_name: t.team_name, track: t.track,
      judges: t.cards.length,
      judgeNames: t.judgeNames,
      raw: mean(t.cards.map((c) => c.raw)),
      score: mean(t.cards.map((c) => c.normalised)),
      dimensions,
      // A single card is not wrong, but it is one person's opinion and the
      // reader should know before it decides an award.
      singleJudge: t.cards.length === 1,
      fullyNormalised: t.cards.every((c) => c.fullyNormalised),
    }
  })
  teams.sort((a, b) => b.score - a.score)
  return { round, teams, judgeCount: byJudge.size, cards: rows.length }
}

/**
 * Awards: N distinct teams per track, one per category.
 *
 * Chooses the assignment maximising the total of the relevant dimension scores,
 * searched over the top candidates — so a team topping two categories keeps the
 * one where its margin is larger, and the other goes to whoever is genuinely
 * next best at it. Ties break on overall score.
 */
export function awards(teams, categories) {
  const byTrack = new Map()
  for (const t of teams) {
    const k = t.track || 'unassigned'
    if (!byTrack.has(k)) byTrack.set(k, [])
    byTrack.get(k).push(t)
  }

  const out = []
  for (const [track, pool] of byTrack) {
    const top = (dim, n = 8) =>
      [...pool].sort((a, b) => (b.dimensions?.[dim] || 0) - (a.dimensions?.[dim] || 0)).slice(0, n)
    const candidates = [...new Set(categories.flatMap((c) => top(c.dimension)))]

    let best = null
    const walk = (i, picked) => {
      if (i === categories.length) {
        const total = categories.reduce((s, c, k) => s + (picked[k].dimensions?.[c.dimension] || 0), 0)
        const tie = picked.reduce((s, p) => s + (p.score || 0), 0)
        if (!best || total > best.total || (total === best.total && tie > best.tie)) best = { total, tie, picked: [...picked] }
        return
      }
      for (const c of candidates) {
        if (picked.includes(c)) continue
        picked.push(c); walk(i + 1, picked); picked.pop()
      }
    }
    if (candidates.length >= categories.length) walk(0, [])

    out.push({
      track,
      teamCount: pool.length,
      // Fewer teams than categories is a real state — a track can be small —
      // and it must not silently award the same team twice.
      insufficient: candidates.length < categories.length,
      winners: (best?.picked || []).map((t, i) => ({
        category: categories[i].id,
        label: categories[i].label,
        dimension: categories[i].dimension,
        team_code: t.team_code, team_name: t.team_name,
        dimensionScore: t.dimensions?.[categories[i].dimension],
        judges: t.judges,
        singleJudge: t.singleJudge,
      })),
    })
  }
  return out
}

/** Who scored how much, and which teams rest on one opinion. */
export async function coverage(round = 'expo', { eventSlug } = {}) {
  requireEventSlug(eventSlug)
  const sql = db()
  const perJudge = await sql`
    select j.name, count(s.id)::int cards
    from judges j left join scores s on s.judge_id = j.id and s.round = ${round}
    where j.event_slug = ${eventSlug}
    group by j.name order by cards desc`
  const perTeam = await sql`
    select t.code, t.name, t.track, count(s.id)::int cards
    from teams t left join scores s on s.team_id = t.id and s.round = ${round}
    where t.event_slug = ${eventSlug} and t.archived_at is null and t.is_fixture = false and t.status = 'validated'
    group by t.code, t.name, t.track order by cards, t.code`
  return {
    judges: perJudge,
    unscored: perTeam.filter((t) => t.cards === 0),
    singleCard: perTeam.filter((t) => t.cards === 1),
    covered: perTeam.filter((t) => t.cards >= 2).length,
    // One judge carrying a third of the load is a fragility, not a virtue.
    busiest: perJudge[0] || null,
  }
}

/**
 * Is the panel plan actually possible?
 *
 * Run this the week before, not the afternoon of. 111 teams, 7 judges and a
 * two-hour window is 3.8 minutes per team at two judges each — not enough for
 * a team to demo anything, and it was discovered after judging had finished.
 */
export function capacity({ teams, judges, windowMinutes, judgesPerTeam = 2, minMinutes = 5 }) {
  const teamsEach = (teams * judgesPerTeam) / judges
  const minutesPerTeam = windowMinutes / teamsEach
  return {
    teams, judges, judgesPerTeam,
    teamsPerJudge: Number(teamsEach.toFixed(1)),
    minutesPerTeam: Number(minutesPerTeam.toFixed(1)),
    feasible: minutesPerTeam >= minMinutes,
    advice: minutesPerTeam >= minMinutes
      ? null
      : `${minutesPerTeam.toFixed(1)} minutes per team is not enough to demo anything. Either drop to ${judgesPerTeam - 1} judge${judgesPerTeam - 1 === 1 ? '' : 's'} per team, add ${Math.ceil((teams * judgesPerTeam * minMinutes) / windowMinutes) - judges} more judges, or lengthen the window.`,
  }
}
