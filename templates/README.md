# Templates

One file per message, so the subject and the body are edited in the same place.

```
subject: See you at {{event_title}} on Saturday

Hi {{first_name}},

Doors open at 9. Your door pass, to open on your phone at the entrance:
{{pass_url}}

To stop hearing from us: {{unsubscribe_url}}
```

The first line is `subject: …`. Then a blank line, then the body, as plain text.

## Sending one with `community-agent send`

```
community-agent send --event <slug> --template <name> --to <segment>
```

`--template reminder` reads `templates/reminder.txt` in your project first, then
the one shipped with community-agent. `reminder.txt` is shipped ready to send;
copy it into your project's `templates/` to change the wording. `--to` is one of:

| Segment          | Who                                                   |
| ---------------- | ----------------------------------------------------- |
| `registered`     | everyone registered for the event                     |
| `checked-in`     | everyone checked in at the door (check-in must be on) |
| `not-checked-in` | everyone registered and not checked in (likewise)     |
| `speakers`       | confirmed speakers with an email, on a confirmed session (speakers must be on) |
| `volunteers`     | confirmed volunteers (crew must be on; add them with `people import`) |

Each address gets one message, however many times it registered.

Without `--send` nothing is sent. The command prints how many people would get
the message and why the rest would not, and writes one complete message (headers
and body, as the first recipient would get it) to
`.data/previews/<event>-<template>.txt`. That file contains one person's address.

- `--test you@example.org` sends one copy to that address only, with `[TEST] `
  in front of the subject. It names nobody: `{{first_name}}` is `there` and
  `{{pass_url}}` is a marked sample, not anybody's pass. It is not recorded, so
  it does not count as sent.
- `--send --confirm <N>` sends, where `N` is the count the dry run prints. The
  count is worked out again at the moment of sending; if anybody has registered,
  opted out or been sent it since, the numbers differ and nothing is sent.

Everyone who has been sent a template for an event is skipped next time, so
running the same send twice writes to each person once. People who have
unsubscribed are counted and never written to.

## Placeholders

| Placeholder           | Becomes                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `{{first_name}}`      | the first word of the registered name; capitalised if the name was typed all in one case; `there` if there is no name |
| `{{event_title}}`     | the event's title from `community.config.js`                                              |
| `{{pass_url}}`        | the person's own signed door pass; needs check-in on for the event                       |
| `{{unsubscribe_url}}` | the person's own signed unsubscribe link                                                  |
| `{{session_title}}`, `{{session_time}}`, `{{hall_name}}` | speakers only: the speaker's session, its slot ("Saturday 14 March, 09:30–10:00", event timezone) and hall; two sessions give two lines, in start order |
| `{{crew_url}}`        | volunteers only: their own crew link, empty if they have no hall                          |
| `{{feedback_url}}`    | registration segments: the person's own signed feedback link (one per pass); needs feedback on for the event. The `feedback` template is recorded in the ledger as `feedback:<event>` |
| `{{badge_url}}`       | the event's badge link for the segment: `events[i].badges.speaker` or `.volunteer` for those segments, else `.attendee`; refused when not set |
| `{{album_url}}`       | the event's photos album, `events[i].album`; refused when not set |
| `{{certificate_urls}}` | only for `community-agent certificates`, which sends the `certificate` and `certificate-volunteer` templates: one email per address, one link per pass |

A segment that cannot fill a placeholder refuses the template in the dry run,
naming it: registrations cannot fill the session ones or `{{crew_url}}`,
speakers cannot fill `{{pass_url}}`, `{{crew_url}}` or `{{feedback_url}}`, volunteers cannot fill
`{{pass_url}}`, `{{feedback_url}}` or the session ones. `speaker-welcome`, `speaker-guide` and
`volunteer-welcome` and `feedback` ship ready to send.

Any other `{{…}}` stops the command before anything is read or sent, naming it.
Every message also carries `List-Unsubscribe` headers, so mail clients show
their own unsubscribe button; putting `{{unsubscribe_url}}` in the body as well
is still the kind thing to do.

## When what a person should get has changed

The send-once ledger is keyed by template name and address. Anything per-person
that changes after a send (a new crew link, a moved session) will NOT go out
again under the same template name: the person is skipped as already sent. Copy
the template to a new name, for example `volunteer-welcome-2`, and send that.
The dry run says how many "already sent this template".

## The other templates here

`registration.txt` (the registration confirmation) and `welcome.txt` (the
hackathon team welcome, used by `mail:test`) are sent by the platform itself, not
by `send`. They use dotted names such as `{{ event.title }}` and
`{{ person.name }}`, filled in by the code that sends them.
