# Explainer — script

*History: this is the buildathon-agent explainer, recorded before the project
became community-agent and covered meetups and conferences. It describes the
hackathon half only and is kept as it was cut. A community-agent explainer has
not been made.*

Roughly two minutes. Written to be read aloud at an unhurried pace; the timings
in `scenes.json` are derived from these lines, so if you rewrite a line the
scene it belongs to should be re-timed with it.

The rule for the whole thing: **claim only what is true.** The strongest asset
this project has is that its numbers are real and its limits are stated. A
launch video that oversells is the one thing that would spend that.

---

**1 · Title** *(4s)*

> buildathon-agent. Everything a hackathon needs after the sign-up form.

**2 · The problem** *(11s)*

> Registration is the easy half. The hard half is the weekend: four hundred
> badges, three meal services, who is entitled to what, mentors, judges,
> repositories — and a spreadsheet that becomes the single point of failure at
> nine on a Saturday morning.

**3 · What it is** *(10s)*

> This is that half, as software. Registration through judging, with an AI agent
> alongside you — and the operational parts that usually get improvised.

**4 · The scanner** *(12s)*

> A volunteer opens one page on their phone. It works offline, because venue
> wifi fails at exactly the moment four hundred people arrive. Nothing scans
> before check-in. And no refusal ever tells a volunteer to turn somebody away —
> that is a question for the help desk, not a counter.

**5 · The floor** *(13s)*

> The ops screen answers one question honestly: how much is left. Every count is
> shown against the people actually entitled to that thing, not everyone who
> ever registered. Get that denominator wrong and a dinner service that has fed
> everybody reads as forty-one per cent — so you open a queue nobody is standing
> in.

**6 · Judging** *(11s)*

> Scores are normalised per judge, so a team is not punished for which judge
> reached their table. Awards resolve to distinct teams. And you can ask, before
> the day, whether your panel is even possible.

**7 · After** *(11s)*

> A signed link, no login, nothing required. And when you read the answers, the
> response rate is the headline — under thirty replies the averages are hidden,
> because a thin number gets quoted in a report for a year.

**8 · The agent** *(14s)*

> It is built to be run by a person and an agent together. One rule sits above
> the rest: report only what you observed. Not what you attempted. That rule
> exists because a mail run once printed "nine sent" when all nine had failed,
> and two hundred and fifty-six people got a link that was signed with the wrong
> key.

**9 · Guardrails** *(10s)*

> So the agent reads freely, and asks first before it mails anybody, retires
> anybody, or publishes anything. Approval covers the thing approved — not the
> next thing like it.

**10 · Provenance** *(13s)*

> None of this is theoretical. It was built by running an event: a thousand and
> thirty-one registrations, three hundred and seventy-two people through the
> door, eighteen hundred scans, two hundred and four scorecards.

**11 · The honest part** *(10s)*

> The designs are proven. This implementation is new — it has run zero events.
> That is in the README, and it will stay there until it is not true.

**12 · Start** *(9s)*

> Clone it, copy two files, point it at a Postgres database. One dependency, no
> build step.

**13 · Close** *(5s)*

> github.com/s1dd4rth/buildathon-agent

---

## Recording it yourself

The rendered video carries these lines as on-screen captions and has no audio,
so a voice track can be laid over it without re-cutting. `scenes.json` holds
each scene's start and duration.

If you record: read slightly slower than feels natural, and leave the numbers in
scene 10 room to land — they are the part that earns the rest.
