---
name: import-attendees
description: Import ticket buyers from a ticketing CSV export into an event as registrations, with a dry run first.
---

# Import attendees

1. Ask for the event slug, the CSV path and which ticketing export it is (ticket9, konfhub, luma, eventbrite, razorpay, or a path.json mapping).
2. `community-agent import --event riverside-conf-27 --csv export.csv --map ticket9` is a dry run and writes nothing.
3. Show the person the counts and every warning the dry run printed, without pasting any names or addresses. Ask: "Add these N registrations?"
4. Only after their yes: `community-agent import --event riverside-conf-27 --csv export.csv --map ticket9 --commit`.
5. `community-agent status --event riverside-conf-27`, and quote registered with its total.

## Rules

- Never run a real send without the person's yes to the count the command printed.
- Before any real send, the test copy goes to the person's own address.
- Never paste attendee names or addresses into chat. Quote counts, not people.
- Quote the denominator with every figure ("312 of 314 registered").
- Report only what the command printed. If a command failed or printed nothing, say so.
- Never send WhatsApp or SMS to a contact list. The toolkit does not, and you must not improvise it.
- Never enter passwords or payment details for the person. Ask them to do it.
