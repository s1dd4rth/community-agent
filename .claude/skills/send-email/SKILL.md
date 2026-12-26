---
name: send-email
description: Email one segment of an event (reminder, welcome, feedback, badge and so on) safely: dry run, preview, test copy, then send on a yes to the count.
---

# Send an email

1. Ask which event, which template (the files in `templates/`, for example reminder) and which segment: registered, checked-in, not-checked-in, speakers or volunteers.
2. `community-agent send --event riverside-conf-27 --template reminder --to registered` is a dry run. It prints the count, the subject and a preview file under `.data/previews/`.
3. Show the person the count, the subject and the preview file path. Do not paste recipients.
4. Ask for their own address, then `community-agent send --event riverside-conf-27 --template reminder --to registered --test you@example.org`. They check the copy arrived.
5. Ask: "Send to N people?" using the dry run's count. Wait for a clear yes to that number.
6. `community-agent send --event riverside-conf-27 --template reminder --to registered --send --confirm <N>`, with the count they said yes to. If it refuses because the count moved, go back to step 2 and show the new count.
7. Read the result. Report what the provider confirmed as sent, and the failed and unattempted counts and the retry time, exactly as printed.

## Rules

- Never run a real send without the person's yes to the count the command printed.
- Before any real send, the test copy goes to the person's own address.
- Never paste attendee names or addresses into chat. Quote counts, not people.
- Quote the denominator with every figure ("312 of 314 registered").
- Report only what the command printed. If a command failed or printed nothing, say so.
- Never send WhatsApp or SMS to a contact list. The toolkit does not, and you must not improvise it.
- Never enter passwords or payment details for the person. Ask them to do it.
