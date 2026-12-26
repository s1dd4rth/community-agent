# Contributing

The most useful contribution is **running this for a real event and telling us
what broke.** The rules in here were settled by one weekend at one venue with
one set of assumptions — about food, wifi, badge stock, how many judges turn up.
A second event in a different country will find things a code review cannot.

## What makes a good change here

**Say what happened, not what is tidier.** Nearly every non-obvious line in this
repository exists because something failed in front of people, and the comment
above it says what. A change that removes one of those needs to explain why the
failure cannot recur — otherwise it will, and the next person will fix it again
from scratch.

**Defaults are a safety feature.** Send paths dry-run, `mail.provider` is
`console`, an unset signing secret refuses rather than falling back. If a change
makes the convenient path the unsafe one, it is the wrong change even when it is
less code.

**Never report success you have not observed.** A count that is a claim rather
than an observation is the most expensive bug class in this codebase — it has
produced "9 sent" when nine had failed, and 256 links that were all rejected. If
your code reports an outcome, something must have confirmed it.

## Tests

```bash
npm install
npm test
```

Nothing to set up first: the suite runs against `community.config.example.js`
via `COMMUNITY_CONFIG`, because `community.config.js` is yours and is not in the
repository. A test suite that goes red on a fresh clone teaches people that red
is normal.

No live database required: the tests use a tagged-template fake, because a test
that needs Postgres gets skipped on a laptop at 2 AM, which is exactly when you
want it.

Tests here assert **behaviour under failure**, not coverage. Before you submit,
break your own fix and check a test goes red — a test that passes with the
change reverted is not testing the change. Two examples in `test/links.test.mjs`
were verified that way.

## Personal data

This software processes personal data, often about students and sometimes about
minors. Read `PRIVACY.md` before adding a field, a log line, or an export.

Do not put real participant data in a test, a fixture, an issue or a screenshot
— not even a name. Use `P-0001`, `example.org`, and invented teams.

## Scope

Event-specific rules belong in `community.config.js`, not in the code. If you
find yourself editing a module to change a track name, a scan kind or an award,
that is a missing config field and the config is where the fix goes.
