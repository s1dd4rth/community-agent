// A checklist that lives in each team's repository.
//
// Teams tick where they already work; nobody reports progress to anybody, and
// an organiser can read the state of a hundred teams without asking a single
// question. That part worked well.
//
// TWO THINGS TO KNOW BEFORE TRUSTING THE OUTPUT.
//
// Ticking a box IS a commit. So a team can push all evening, look active on
// every dashboard, satisfy "everything is pushed", and have written no code —
// sixteen teams were in exactly that state at midnight, one of them with eleven
// of sixteen ticked and an empty repository. Read this next to what is actually
// in the repo, never instead of it.
//
// And a failed read must never become a zero. The first version returned null
// on any error and the caller counted it as "nothing ticked", which reported a
// 449-file repository as empty and nearly sent that team a mail telling them
// they had written nothing.
import { loadConfig } from './config.js'
import { viewFor } from './events.js'

// An invisible marker per item. GitHub renders HTML comments as nothing, so the
// file reads as a clean checklist to a team while staying machine-readable to
// us — and matching on the marker rather than the text means a team can reword
// a line, or add notes after it, and tracking still works. They will.
export const marker = (phase, id) => `m:${phase}-${id}`

export async function renderMarkdown(team, { config, eventSlug } = {}) {
  const cfg = config || viewFor(await loadConfig(), eventSlug, 'milestones')
  const phases = cfg.milestones || []
  const head = `# ${team.name} — milestones

Tick a box when it is true. Edit this file on GitHub (pencil icon, top right),
change \`- [ ]\` to \`- [x]\`, commit. That is all — we read it from here, so you
never have to tell anybody separately.

**We check this live.** If a box is not ticked we assume it is not done, and
somebody may come and ask why. That is the point of it: the earlier anyone
notices you are stuck, the more time is left to fix it.
`
  const body = phases.map((p) => {
    const rows = p.items.map((i) => `- [ ] ${i.text} <!--${marker(p.id, i.id)}-->`).join('\n')
    return `\n## ${p.title}\n\n${rows}\n`
  }).join('')
  return `${head}${body}`
}

/**
 * Parse a MILESTONES.md back into { marker: boolean }.
 *
 * Tolerant on purpose. A team that reformats the file, reorders sections or
 * writes notes after a line should still be counted — the marker is the only
 * thing that has to survive, and it is invisible, so there is no reason to
 * delete it.
 */
export function parseMarkdown(text) {
  const done = {}
  const re = /^\s*[-*]\s*\[([ xX])\][^\n]*?<!--\s*(m:[a-z0-9-]+)\s*-->/gm
  let m
  while ((m = re.exec(text || '')) !== null) done[m[2]] = m[1].toLowerCase() === 'x'
  return done
}

export async function summarise(done, { config, eventSlug } = {}) {
  const cfg = config || viewFor(await loadConfig(), eventSlug, 'milestones')
  const phases = cfg.milestones || []
  const byPhase = {}
  let total = 0, hit = 0
  const missing = []
  for (const p of phases) {
    let d = 0
    for (const i of p.items) {
      const k = marker(p.id, i.id)
      total++
      if (done[k]) { d++; hit++ } else missing.push(k)
    }
    byPhase[p.id] = { done: d, total: p.items.length }
  }
  return { done: hit, total, byPhase, missing }
}

/**
 * Read the board across many teams.
 *
 * `read` is injected — it fetches MILESTONES.md for a repo and returns its text,
 * null if the file is absent, or throws if the read FAILED. That distinction is
 * the whole point: absent means "not seeded yet", failed means "we do not know",
 * and collapsing the two into zero is how a working team looks idle.
 */
export async function board(teams, read, { config, eventSlug } = {}) {
  const cfg = config || viewFor(await loadConfig(), eventSlug, 'milestones')
  const rows = []
  for (const t of teams) {
    try {
      const text = await read(t)
      if (text == null) { rows.push({ ...t, state: 'not_seeded', done: 0 }); continue }
      const s = await summarise(parseMarkdown(text), { config: cfg })
      rows.push({ ...t, state: 'ok', ...s })
    } catch (e) {
      // Unreadable is its own state and is EXCLUDED from totals, never counted
      // as zero.
      rows.push({ ...t, state: 'unreadable', detail: String(e.message || e).slice(0, 120) })
    }
  }
  const ok = rows.filter((r) => r.state === 'ok')
  return {
    teams: rows,
    counted: ok.length,
    unreadable: rows.filter((r) => r.state === 'unreadable').length,
    notSeeded: rows.filter((r) => r.state === 'not_seeded').length,
    ticked: ok.reduce((a, r) => a + r.done, 0),
    possible: ok.reduce((a, r) => a + r.total, 0),
  }
}
