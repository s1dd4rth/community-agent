# Import mappings

`community-agent import --event <slug> --csv <file> --map <name|path.json>` reads a ticketing tool's CSV export. A mapping says which columns hold the buyer's email, name and ticket id.

```json
{ "source": "ticket9", "columns": { "email": "Email", "name": "Name", "ticketId": "Receipt" }, "keep": ["Ticket Type"] }
```

- Column names match regardless of case and spacing. `name` can be a list of columns (first and last name), joined with a space.
- `keep` copies those columns into the registration's payload.
- Each row's id is `<source>:<event>:<ticketId>`, with `-2`, `-3` for a ticket id repeated in the file. Importing the same file again adds nothing.

Choose a per-ticket or per-attendee id column, not an order id. A group order shares one id, so its tickets get `-2`, `-3` suffixes by file order, and a later export that orders rows differently can shift them.

## What has been checked

| Mapping | Status |
| --- | --- |
| `ticket9` | `Receipt`, `Name` and `Email` are from a real export. |
| `konfhub`, `luma`, `eventbrite`, `razorpay` | **Unverified** (`"_unverified": true`). Written from memory of each tool's export, not checked against a real file. Compare the header row of your export and edit the mapping before relying on it. |

If a header does not match, the import reports the rows as invalid (no ticket id, no email) in the dry run rather than adding them.
