---
name: run-the-day
description: Run a conference day: load the agenda, give each hall a crew link, watch status every hour and review missed-scan reports.
---

# Run the conference day

1. `community-agent agenda import --event riverside-conf-27 --from config` is a dry run. Show the counts; after their yes, `community-agent agenda import --event riverside-conf-27 --from config --commit`.
2. `community-agent posters --event riverside-conf-27 --out posters` writes the hall posters to print.
3. `community-agent people import --event riverside-conf-27 --kind volunteer --file volunteers.csv` is a dry run for volunteers. After their yes, `community-agent people import --event riverside-conf-27 --kind volunteer --file volunteers.csv --commit`.
4. For each hall, after the person says yes: `community-agent crew add --event riverside-conf-27 --role hall --hall hall-a --label "Hall A manager"`. A crew link is a credential: give it only to the person, who passes it to the hall manager. Never post it anywhere else.
5. `community-agent crew list --event riverside-conf-27` shows which links are live.
6. Every hour: `community-agent status --event riverside-conf-27`. Quote each figure with its total.
7. `community-agent missed --event riverside-conf-27` lists reports. Decide them one at a time with the person, from the talk and the note: `community-agent missed --event riverside-conf-27 --accept <id>` or `community-agent missed --event riverside-conf-27 --decline <id>`. There is no accept-all.

## Rules

- Never run a real send without the person's yes to the count the command printed.
- Before any real send, the test copy goes to the person's own address.
- Never paste attendee names or addresses into chat. Quote counts, not people.
- Quote the denominator with every figure ("312 of 314 registered").
- Report only what the command printed. If a command failed or printed nothing, say so.
- Never send WhatsApp or SMS to a contact list. The toolkit does not, and you must not improvise it.
- Never enter passwords or payment details for the person. Ask them to do it.
