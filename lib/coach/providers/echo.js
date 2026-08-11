// Prints the question instead of asking it. The default, deliberately.
//
// The mail module has `console` for the same reason: what you get before you
// have configured anything must not be able to reach a participant. Here the
// risk is subtler than an unwanted email. A coach review is stored, and a
// stored review is later mailed out — so a plausible-looking placeholder is
// more dangerous than an obvious failure. Somebody would send it.
//
// Hence: no verdict, and feedback that could not be mistaken for a judgement.
// The sweep, the cooldown, the idempotent snapshot and the mail path can all be
// exercised end to end against this, and nothing that comes out of it reads as
// anything but scaffolding.
//
// It is also how you read the prompt before trusting it to a cohort. Run one
// sweep on echo and look at what you were about to ask.
import { printable } from '../prompt.js'

export const name = 'echo'

export async function ask(input) {
  const line = '─'.repeat(72)
  console.log(`\n${line}\nCOACH  ${input?.team?.code ?? '—'}  ${input?.team?.name ?? ''}  (revision ${input?.iteration ?? 1})\n${line}`)
  console.log(printable(input))
  console.log(line)

  // `verdict: null` and not one of the real ones. `coachOne` stores it as null,
  // which is visibly incomplete anywhere it is read, and `parseResult` is
  // bypassed on purpose — this is not pretending to be a review.
  return {
    verdict: null,
    feedback:
      '[echo provider] No model was called. This is placeholder text written by ' +
      'the coach scaffolding, not a review of your proposal, and it must not be ' +
      'sent to anybody. Set coach.provider in hackathon.config.js to run a real one.',
  }
}
