---
name: run-the-day
description: Run a conference day: load the agenda, give each hall a crew link, watch status every hour and review missed-scan reports.
---

# Run the conference day

1. `community-agent agenda import --event riverside-conf-27 --from config` is a dry run. Show the counts and ask before `--commit`.
2. `community-agent posters --event riverside-conf-27 --out posters` writes the hall posters to print.
3. For each hall, after the person says yes: `community-agent crew add --event riverside-conf-27 --role hall --hall hall-a --label "Hall A manager"`. A crew link is a credential; hand it to the person, never into chat logs beyond them.
4. `community-agent people import --event riverside-conf-27 --kind volunteer --file volunteers.csv` is a dry run for volunteers. Ask before `--commit`.
5. Every hour: `community-agent status --event riverside-conf-27`. Quote each figure with its total.
6. `community-agent crew list --event riverside-conf-27` to see which links are live.
7. `community-agent missed --event riverside-conf-27` lists reports. Decide them one at a time with the person, from the talk and the note: `--accept <id>` or `--decline <id>`. There is no accept-all.
8. Never refuse a scan, and never call a crew phone in the wrong mode a bug: the scan was stored and the missed report is the fix.

## Rules

- Never `--send` without the person's yes to the count the command printed.
- Before any real send, the test copy goes to the person's own address.
- Never paste attendee names or addresses into chat. Quote counts, not people.
- Quote the denominator with every figure ("312 of 314 registered").
- Report only what the command printed. If a command failed or printed nothing, say so.
- Never send WhatsApp or SMS to a contact list. The toolkit does not, and you must not improvise it.
- Never enter passwords or payment details for the person. Ask them to do it.
