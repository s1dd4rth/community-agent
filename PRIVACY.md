# Before you deploy this

This software collects and stores personal data about the people attending your
event: names, email addresses, institutions, team membership, and — depending
which modules you enable — dietary and accessibility needs, guardian consent for
under-18s, and a record of who was in the building and when.

That makes you the data controller. This document is not legal advice; it is the
short list of things the system's design assumes you will do.

**Collect the narrowest thing that answers your question.** The event this came
from asked whether somebody was over 18 rather than for a date of birth, because
the only thing it needed to know was whether a guardian consent form was
required.

**Do not let personal data reach your source repository.** Operational scripts
that name participants, quote their emails, or embed participant codes are the
reason its predecessor could never be open sourced: 187 addresses in the working
tree and 229 across its history. Keep that work in a private operational
repository, or parameterise it.

**Retire, do not delete.** Every module here soft-deletes with a reason and an
actor, so a mistake is reversible and a participant can be told what happened to
their record. During one weekend, seven people were wrongly retired on a bad
inference and restored within the hour because the log made it possible.

**Have a deletion route.** Participants can ask you to erase their data after
the event. Decide now what that means for scan logs and scorecards, and write it
down before anyone asks.

**Minors need more care than the rest.** If under-18s attend, guardian consent
is a legal requirement in most jurisdictions, and their data warrants a shorter
retention period than everybody else's.
