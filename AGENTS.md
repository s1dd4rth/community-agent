# Running community events with an agent

community-agent is built to be operated by a person **and** an AI agent working
together, for meetups, conferences and hackathons. The modules are small, the
arguments are explicit, and every destructive path is gated — not because agents
are careless, but because the consequences here are people: a pass that will
not scan, a meal somebody is refused, an email to four hundred people that
cannot be recalled.

This file is the operating brief. If you are an agent, read it before acting.

## The commands

`npx community-agent <command>`, or `node bin/community-agent.mjs <command>` in
a clone. --help after any command prints its options.

| Command | What it does | Reaches people? |
|---|---|---|
| `community-agent init` | Writes `community.config.js` and `.env`, creates the tables. Re-runnable. | No |
| `community-agent event add` | Adds an event to `community.config.js`. | No |
| `community-agent setup` | Creates the tables the config's events need. Re-run after switching a feature on. | No |
| `community-agent import --event <slug> --csv <file> --map <name>` | Adds ticketing buyers as registrations. Dry run unless --commit. | No, but it writes rows: show the dry run first |
| `community-agent agenda import --event <slug> --from <config\|csv\|sessionize>` | Loads halls, sessions and speakers. Dry run unless --commit. | No, but it writes rows: show the dry run first |
| `community-agent crew add --event <slug> --role <hall\|control> --label <label>`, `community-agent crew list`, `community-agent crew revoke <id>` | Makes, lists and stops crew links. | No, but a link is a credential |
| `community-agent people import --event <slug> --kind volunteer --file <csv>` | Adds volunteers; a hall gets a crew link. Dry run unless --commit. | No |
| `community-agent missed --event <slug>` | Lists missed-scan reports; --accept <id> or --decline <id> decides one. | No |
| `community-agent posters --event <slug> [--out <dir>]` | Writes the hall poster SVGs. | No |
| `community-agent status [--event <slug>]` | Per-event figures, each with its total. | No |
| `community-agent send --event <slug> --template <name> --to <segment>` | Emails one segment. Dry run unless --send --confirm <N>. | **Yes** |
| `community-agent mail:test <address>` | One test message to one address. | Yes, to that address |
| `community-agent certificates --event <slug> --kind <participation\|volunteer\|speaker>` | Emails each person their certificate links, one email per address. Dry run unless --send --confirm <N>. | **Yes** |
| `community-agent report --event <slug> [--out <file.md>] [--json]` | The post-event report; every figure with its denominator. Read-only. | No |
| `community-agent key:check` | Checks this machine's signing key matches the server's. | No |

`npm run demo` starts a seeded, in-memory instance with every event in the
config. Nothing in it is real and nothing in it can reach anyone.

## Every command that reaches people runs dry first

send (and anything like it added later) prints what it would do and sends
nothing unless given --send, and --send is refused unless
--confirm <N> equals the count the dry run prints at that moment. So:

1. **Dry run.** `community-agent send --event <slug> --template <name> --to <segment>`.
   It prints the count and the subject, and writes one full rendered message to
   a preview file under `.data/previews/`.
2. **Show a human** the count, the subject and that preview file. Optionally
   send one copy to them with --test <their address>.
3. **Wait for their yes** to that count.
4. Only then --send --confirm <N>, with the `N` they saw. If the count has
   moved since the dry run, the command refuses; dry run again and show the new
   count rather than editing `N` to match.

Never pick `N` yourself from a dry run nobody looked at. The confirm flag exists
so that a person has seen the number before it goes.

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
- Run any `dryRun: true` / --send-less path. That is what they are for.
- Compute, summarise, cross-check, and report.
- Write to a scratch file and show it.

## What you must confirm with a human first

- **Sending mail to participants, registrants, speakers or anyone else.** Any of
  it. Show the recipient count, the subject, and the full body of at least one
  message (the dry run's preview file), then wait.
- **Importing a CSV with --commit.** Show the dry run's counts first.
- **Retiring or disabling a person or team.** Never silently. It goes through
  the recorded path with a reason so it can be undone, and a human decides.
- **Anything that creates public artefacts** — repositories, published pages.
- **Deleting.** Prefer archiving; a registrant is never deleted.

If a human has approved an action once, that approval covers that action, not
the next one like it.

## Talk check-in and the conference day

The rules the code enforces, which you must not work around:

- **Never refuse a scan.** A scan with a valid pass and a valid hall code is stored whatever the
  time. The reply says `early`, `late`, `between` or `ok`, never an error. Do not add a check that
  rejects one.
- **Count talks, not minutes.** Attendance is "checked in to the talk". Minutes are reported and
  never gate anything.
- **No remote check-in.** Only a signed hall code from a poster is stored from an attendee's pass,
  and the day app has no manual hall picker. Do not add a way to check in from home. Only a crew
  link (server-set, one hall) can record a scan without a code.
- **Crew phones never lose a scan.** They queue scans on the device and resend them with the same id
  until the server acknowledges them, and a retried id is stored once. Do not treat a delayed scan as
  missing; check again after the phone is back on the network.
- **Crew mode.** A hall crew screen is in IN or OUT, shown as a full-width coloured band, and says
  so in words when OUT is selected before the session has started. Never describe it as a bug when
  a crew phone was in the wrong mode: the scan was stored and the report is the fix.
- **Re-import never revokes.** agenda import withdraws only rows of its own source and never
  deletes. people import never revokes or re-issues a crew link, and a volunteer moved to another
  hall keeps the old link live until a person runs crew revoke.
- **Missed reports are decided one at a time**, from the talk and the note. There is no accept-all.

On the day, without asking, you may run status, missed (list only), crew list,
agenda import and people import as dry runs, and read anything. You must ask a human before:

- any --commit (show the dry run's counts first),
- crew add (it mints a credential: anyone holding the link can scan for that hall),
- crew revoke (it stops a hall manager's phone at once, mid-session),
- missed --accept or --decline,
- any --send, with the count and the preview, as below.

If a human approved one of these, that covers that one action, not the next like it.

## Certificates and the report

- **`community-agent certificates` runs in the same order as send:** dry run, then --test <address>
  to the person's own address, then --send --confirm <N> on their yes to that count. A person with
  two passes gets one email listing both links.
- **People whose name the PDF font cannot draw** (Tamil, Devanagari, emoji) are listed in the dry run
  by registration id as `needs a font`, and are left out of the send. The fix is certificates.font
  in the config (a TTF path), not a blank certificate. Never paste those names into chat.
- **Certificate rules count talks, never minutes.** A rule satisfied by an accepted missed-scan
  report counts; a declined one does not.
- **`community-agent report` reads and counts; it sends nothing.** Every section states its source
  and each figure its denominator. A feature that was off reads "Not collected (<feature> was off)",
  never a zero. Run before the event it prints zeros with denominators and does not fail.
- Skills and their order for the usual jobs are under "Skills" below.

## Skills

Five Claude Code skills in `.claude/skills/` walk the usual jobs as plain steps over the commands above:

| Skill | Use it to |
|---|---|
| `.claude/skills/community-setup` | Run `community-agent init`, then `community-agent setup`, then `npm run demo`. |
| `.claude/skills/import-attendees` | Run `community-agent import` as a dry run, show the counts, add the commit flag on a yes. |
| `.claude/skills/send-email` | Run `community-agent send` as a dry run, show the preview, send a test copy to the person's own address, then send with their confirmed count. |
| `.claude/skills/run-the-day` | Run `community-agent agenda import`, `community-agent crew add` per hall, `community-agent status` hourly, `community-agent missed` for review. |
| `.claude/skills/close-out` | Run `community-agent missed`, then certificates, feedback and badge emails, then `community-agent report` with an output file. |

Every skill says: never send without a yes to the printed count; the test copy goes to the
person's own address first; never paste attendee names or addresses into chat; quote denominators;
report only what the command printed; never send WhatsApp or SMS to a contact list; never enter
passwords or payment details for the person. `test/skills.test.mjs` fails if a skill or this file
names a command, flag or script that does not exist, or names a real send before a test copy of the same command.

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

From the command line, send does the second check for you (it is the dry run
above). Then send, and **read the result object**. `sent` is the number confirmed by the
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
| Who registered and who came, per event | `community-agent status` |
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
