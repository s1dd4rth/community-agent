---
name: community-setup
description: Set up a new community and its first event with community-agent: ask the questions, write the config, create the tables and try the demo.
---

# Set up a community

1. Ask the person: event type (conference, hackathon or meetup), community name, event title, slug (for example riverside-conf-27), start and end dates, timezone, venue, features to switch on or off, and where the data lives (this laptop, or a hosted Postgres whose connection string they paste themselves).
2. `community-agent init --type conference --community "Riverside Community" --title "Riverside Conf 2027" --slug riverside-conf-27 --start 2027-03-20 --end 2027-03-20 --timezone Asia/Kolkata --venue "Riverside Hall"`, with the person's answers.
3. Only if they chose a hosted database: `community-agent init --where neon --database-url <their string>`. `community-agent init --help` lists every option.
4. `community-agent setup` creates the tables the config's events need. Run it again after switching a feature on.
5. `npm run demo` starts a seeded instance; nothing in it is real and it cannot reach anyone. Tell the person the address it prints.
6. Show the person `community.config.js` and ask them to check names, dates and features before going further.

## Rules

- Never run a real send without the person's yes to the count the command printed.
- Before any real send, the test copy goes to the person's own address.
- Never paste attendee names or addresses into chat. Quote counts, not people.
- Quote the denominator with every figure ("312 of 314 registered").
- Report only what the command printed. If a command failed or printed nothing, say so.
- Never send WhatsApp or SMS to a contact list. The toolkit does not, and you must not improvise it.
- Never enter passwords or payment details for the person. Ask them to do it.
