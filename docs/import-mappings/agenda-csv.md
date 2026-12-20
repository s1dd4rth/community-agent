# Agenda CSV

`community-agent agenda import --event <slug> --from csv --file agenda.csv` reads one row per session. It is a dry run until you add `--commit`.

| Column | Meaning |
| --- | --- |
| `hall` | The hall's name. `Hall A`, `hall a` and `HALL  A` are one hall; the first spelling is the name people see. |
| `date` | `YYYY-MM-DD`. Blank means the event's start date. |
| `start`, `end` | `HH:MM`, wall-clock in the event's timezone. `end` is after `start`. |
| `title` | The title people see. |
| `kind` | `talk` (default), `keynote`, `workshop` or `break`. A break is never counted. |
| `speakers` | Names separated by `;`. |
| `speaker_emails` | Emails separated by `;`, in the same order as `speakers` (leave a slot empty to skip one). |

Header names match whatever the case and spacing (`Speaker Emails`, `speaker_emails`). A BOM and Windows line endings are fine.

- A session's key is `<hall>-<date>-<start>` (`hall-a-20270314-0930`); a hall's key is a slug of its name. Changing a title keeps the key, so check-ins and ratings stay attached. Changing a time makes a new session and withdraws the old one.
- A speaker's key is a slug of their name. The same name on two rows is one person. Two different names that make the same slug get a `-2` suffix, with a warning.
- An email that fails the typo check (`x@gmail.con`) is reported with its row and not stored; the speaker is stored without an email.
- A row with a problem (no hall, a bad time, an end before its start, a second session starting in the same hall at the same time) is listed and skipped. Row numbers count data rows from 1, not counting the header.
- Nothing is deleted. A session or speaker that an earlier CSV import had and this one lacks is withdrawn and named. Config and Sessionize rows are never withdrawn by a CSV import.
- Speakers are stored only when the event has the `speakers` feature on; otherwise the output says "speakers: not stored (speakers is off)".

## Sessionize

`--from sessionize --file all.json` reads the JSON from `https://sessionize.com/api/v2/<id>/view/All`. Keys come from Sessionize's ids (`room-<id>`, `sz-<sessionId>`, `sz-<speakerId>`), so a renamed room or retitled talk keeps its key. Times are read in the event's timezone. A service session is a break. A session with no room or time is skipped and counted as "N unscheduled sessions skipped". Sessionize's export has no speaker emails.
