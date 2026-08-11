# Running an event with an agent

This platform is built to be operated by a person **and** an AI agent working
together. The modules are small, the arguments are explicit, and every
destructive path is gated — not because agents are careless, but because the
consequences here are people: a badge that will not scan, a meal somebody is
refused, an email to four hundred students that cannot be recalled.

This file is the operating brief. If you are an agent, read it before acting.

## The one rule everything else follows from

**Report only what you observed.**

Not what you attempted, not what the code should have done. This system has been
burned by the opposite three times in one week:

- A sender printed `9 sent` from a template that never inspected a result. All
  nine had failed.
- A script signed 256 feedback links with the wrong key. Nothing threw, every
  signature was well formed, and the failure surfaced when a participant said
  the link was broken.
- A repository fetch returned `null` on error, which was counted as zero, and
  37 teams were reported as having written no code when they had.

So: an id, a row count, a status — something the other side returned — or it did
not happen. If you cannot verify an outcome, say that you cannot, and say what
you would need in order to.

## What you may do without asking

- Read anything. Every query path is safe.
- Run any `dryRun: true` / `--send`-less path. That is what they are for.
- Compute, summarise, cross-check, and report.
- Write to a scratch file and show it.

## What you must confirm with a human first

- **Sending mail to participants.** Any of it. Show the recipient count, the
  subject, and the full body of at least one message, then wait.
- **Retiring or disabling a person or team.** Never silently. It goes through
  the recorded path with a reason so it can be undone, and a human decides.
- **Anything that creates public artefacts** — repositories, published pages.
- **Deleting.** Prefer archiving; a registrant is never deleted.

If a human has approved an action once, that approval covers that action, not
the next one like it.

## Before you send anything to people

Two checks, in this order. Both exist because skipping them cost real apologies.

```js
// 1. Will the links you are about to send actually work?
//    This asks the SERVER whether it agrees with your signing key, and returns
//    nothing if it does not. A local check cannot catch a wrong key: the same
//    wrong key signs and verifies happily.
const links = await linksFor(site, codes)

// 2. Who would receive it?
await sendBatch(messages, { dryRun: true })
```

Then send, and **read the result object**. `sent` is the number confirmed by the
provider. `failed` is a list, and it is not decoration — those people did not
get the message. `unattempted` means a daily quota stopped the run partway, and
`retryAt` says when it lifts. Retrying a quota before then can push the window
further out.

## Denominators are the thing you will get wrong

Every proportion in an event has a population, and the obvious one is almost
always wrong. "Everyone who registered" includes people whose teams never
formed, who withdrew, and who never arrived. Reporting 41% when a dinner service
has fed everybody entitled to it is not a rounding error — it sends volunteers
to open a queue that nobody is standing in.

Use `ops.snapshot()`, which carries the eligible population per scan kind, and
quote the denominator whenever you quote the number. When a figure is drawn from
a sample, say the sample size in the same sentence.

## What not to do to a volunteer or a participant

- **Never conclude that somebody should be turned away.** You are not in the
  room. A refusal at a desk is a question for the help desk, and every refusal
  message in this system carries guidance that says so.
- **Never infer that a whole team has withdrawn from one member's absence.**
  That inference was made three times at one event and was wrong three times —
  once for a team dealing with a medical emergency. Check every member.
- **Never mail a person their own low scores unprompted.** Feedback to a team is
  a human decision about a human being, not a data export.

## The coach writes to participants, so treat it as a mail path

A coach review is stored and later sent to the team word for word. Everything
above about sending applies to switching it on.

- **Read the prompt before it reaches a cohort.** `coach.provider = 'echo'`
  prints the assembled question and returns no verdict; one sweep on echo shows
  you exactly what forty teams are about to be asked, and cannot reach a model
  or a person. `printable(input)` from `lib/coach/prompt.js` does the same for a
  single team.
- **An echo review is not a review.** It has no verdict and its text says it must
  not be sent. If you find one in the reviews table, the model was never called
  — say so rather than reporting the sweep as done.
- **Never widen the rubric.** The coach judges against the configured rubric and
  nothing else. Adding a criterion of your own — most often "there is not enough
  AI in this" — sends teams to rebuild something that was never being scored.
- **Never put a number in what a team reads.** Not a score, not a rank, not a
  weight. Give the substance of the judgement and let the rubric stay internal;
  a number turns the conversation into an argument about arithmetic instead of
  about the idea.
- **A failed review is not a verdict.** `sweep` reports `failed` and leaves that
  team due, which is correct. Report the number that actually came back, and the
  number still waiting.

## Useful entry points

| Task | Call |
|---|---|
| The floor, right now | `ops.snapshot()` |
| Was a closure wrong? | `ops.wronglyClosed()` — run after every meal service |
| Can this panel judge these teams? | `judging.capacity({ teams, judges, windowMinutes, judgesPerTeam })` |
| Who rests on one opinion? | `judging.coverage()` |
| Awards, distinct per track | `judging.awards()` |
| Links that are checked first | `feedback.linksFor()`, `links.badgeUrlsFor()` |
| What the answers say | `feedback.summary({ population })` |

## When you are unsure

Say so, early, and say what you would need to be sure. An event runs for
forty-eight hours and every hour you spend hedging is an hour a human could have
spent deciding. A clear "I cannot verify this, here is what I checked" is worth
more than a confident number nobody can trace.
