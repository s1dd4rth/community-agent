---
name: close-out
description: Close an event out: settle missed scans, send certificates, feedback and badge emails, and write the post-event report.
---

# Close out an event

1. `community-agent missed --event riverside-conf-27` until none are open. Decide each with the person.
2. `community-agent certificates --event riverside-conf-27 --kind participation` is a dry run. Show the count and anyone listed as needing a font (by registration id only).
3. `community-agent certificates --event riverside-conf-27 --kind participation --test you@example.org` to the person's own address. After their yes to the count: `community-agent certificates --event riverside-conf-27 --kind participation --send --confirm 300`. Repeat with `--kind volunteer` and `--kind speaker` if wanted.
4. `community-agent send --event riverside-conf-27 --template feedback --to checked-in` is a dry run. Test copy with `--test you@example.org`, then `--send --confirm <N>` on their yes.
5. If badges are configured for the event: `community-agent send --event riverside-conf-27 --template badge --to checked-in`, then the same test copy and confirmed send.
6. `community-agent report --event riverside-conf-27 --out report.md`. Read it back to the person section by section, with each denominator.

## Rules

- Never `--send` without the person's yes to the count the command printed.
- Before any real send, the test copy goes to the person's own address.
- Never paste attendee names or addresses into chat. Quote counts, not people.
- Quote the denominator with every figure ("312 of 314 registered").
- Report only what the command printed. If a command failed or printed nothing, say so.
- Never send WhatsApp or SMS to a contact list. The toolkit does not, and you must not improvise it.
- Never enter passwords or payment details for the person. Ask them to do it.
