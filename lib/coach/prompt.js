// What the coach is asked, and what it is allowed to answer.
//
// This module is the only place that knows how a proposal becomes a question,
// and it is deliberately separate from the providers. Swapping Gemini for ADK,
// or for something that has not been written yet, must not change what a team
// reads — otherwise two teams reviewed an hour apart get different standards
// and neither of them knows why.
//
// It holds no credentials, makes no network call, and is pure. That is what
// makes it testable, and the assembled prompt is worth reading before you point
// this at a real cohort: `printable()` exists for exactly that.

/**
 * The whole vocabulary. A verdict outside this set is a failure, not a value.
 *
 * The platform stores whatever a provider returns, and downstream code branches
 * on it — a mail template picks a subject line from it. A model that answers
 * "Strong" or "good" or "3/5" would sail through storage and surface as a team
 * being sent the wrong letter, or none. So it is checked here, once, and an
 * unknown verdict throws rather than being coerced into the nearest match.
 */
export const VERDICTS = ['strong', 'needs_work']

/** The JSON contract, in the shape Gemini's `responseSchema` wants. */
export const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    verdict: {
      type: 'STRING',
      enum: VERDICTS,
      description: 'strong if the team should proceed to build; needs_work if the proposal needs another pass.',
    },
    feedback: {
      type: 'STRING',
      description: 'Prose addressed to the team. What to change, and why it matters.',
    },
  },
  required: ['verdict', 'feedback'],
}

/**
 * The standing instruction.
 *
 * Two rules here are not stylistic and should survive any edit:
 *
 * 1. NO NUMBERS. The feedback is sent to the team verbatim. Give a team a score
 *    and the conversation becomes an argument about arithmetic instead of about
 *    the idea — and a coach's number is not the number a judge will produce
 *    anyway, so it is a promise nobody made. Say what is weak; never say how
 *    weak.
 * 2. Assess against the configured rubric and nothing else. The rubric is the
 *    organiser's, not the model's. A coach that invents a criterion — most
 *    often "there is not enough AI in this" — sends teams to rebuild something
 *    that was never being scored.
 */
const SYSTEM = `You are reviewing hackathon proposals before a human organiser reads them.

Your feedback is sent to the team word for word. Write to them, not about them.

Rules, in order of importance:

1. Never mention scores, points, weights, rankings, or the review process. No
   numbers of any kind about quality. The team must not be able to reconstruct
   a grade from what you write.
2. Judge ONLY against the rubric given below. Do not introduce criteria of your
   own, and do not penalise a team for a technology choice the rubric does not
   ask for.
3. Be specific. Name the sentence or the gap, and say what would fix it. "The
   problem is vague" helps nobody; "you describe farmers as your users but not
   which decision you are helping them make" is a thing somebody can act on.
4. Lead with what is working. A team that reads only criticism most often
   abandons a good idea rather than fixing it.
5. Two short paragraphs at most. This is read on a phone, at night, by someone
   who is tired.

Answer "strong" when the team should spend their remaining time building rather
than rewriting. Answer "needs_work" when there is a specific gap that would
otherwise cost them the weekend. Being sent back is expensive — it is right when
the proposal cannot be built as written, not when it could merely be better.`

const FIELD_LABELS = {
  problem: 'Problem',
  target_users: 'Target users',
  solution: 'Solution',
  evidence: 'Evidence it matters',
  architecture: 'Architecture',
}

const rubricText = (rubric) =>
  (rubric?.dimensions || [])
    .map((d) => {
      // Anchors, not weights. A weight is a number, and the model is about to
      // write to a team; the less arithmetic in its context the better.
      const anchors = d.anchors
        ? Object.entries(d.anchors)
            .sort(([a], [b]) => Number(a) - Number(b))
            .map(([, text], i, all) => `${i === 0 ? 'weakest' : i === all.length - 1 ? 'strongest' : 'middling'}: ${text}`)
            .join(' | ')
        : ''
      return `- ${d.label}${anchors ? `\n    (${anchors})` : ''}`
    })
    .join('\n')

const proposalText = (fields = {}) =>
  Object.entries(FIELD_LABELS)
    .map(([key, label]) => {
      const value = String(fields[key] ?? '').trim()
      // An empty field is the single most useful signal here, and dropping it
      // would hide it. A proposal with no problem statement is the exact case
      // that had a coach returning needs_work over and over with nobody able to
      // see why: there was nothing there to assess.
      return `${label}:\n${value || '(left blank)'}`
    })
    .join('\n\n')

/**
 * Assemble the question.
 *
 * @param {object} input `{ team, proposal, rubric, iteration }` — exactly what
 *   `coachOne` passes to `ask`.
 * @returns {{ system: string, user: string }}
 */
export function assemble({ team, proposal, rubric, iteration = 1 } = {}) {
  const again = iteration > 1
    ? `\n\nThis is revision ${iteration}. They have been sent feedback before and have changed something. Say what has improved before anything else, and do not repeat a point they have already acted on.`
    : ''
  return {
    system: SYSTEM,
    user: `Rubric for this event:\n${rubricText(rubric)}\n\n---\n\nProposal from team "${team?.name ?? 'unknown'}" (${team?.code ?? '—'}):\n\n${proposalText(proposal)}${again}`,
  }
}

/** The assembled prompt as one string, for reading before you trust it. */
export const printable = (input) => {
  const { system, user } = assemble(input)
  return `${system}\n\n${'─'.repeat(72)}\n\n${user}`
}

/**
 * Check what came back before anybody acts on it.
 *
 * A provider returning something unusable must fail loudly here. `sweep` treats
 * a throw as "this team stays due and gets reported", which is the correct
 * outcome — far better than a null verdict written to the reviews table, where
 * it looks like a completed review and the team never gets picked up again.
 */
export function parseResult(raw, { provider = 'coach' } = {}) {
  let obj = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch {
      throw new Error(`${provider}: expected JSON, got ${String(raw).slice(0, 120)}`)
    }
  }
  if (!obj || typeof obj !== 'object') throw new Error(`${provider}: no result`)

  const verdict = String(obj.verdict ?? '').trim().toLowerCase()
  if (!VERDICTS.includes(verdict)) {
    throw new Error(`${provider}: verdict was ${JSON.stringify(obj.verdict)}, expected one of ${VERDICTS.join(' | ')}`)
  }
  const feedback = String(obj.feedback ?? '').trim()
  // Empty feedback with a verdict is worse than an error: needs_work with
  // nothing to act on is the message that made forty teams feel ignored.
  if (!feedback) throw new Error(`${provider}: verdict "${verdict}" arrived with no feedback`)

  return { verdict, feedback }
}
