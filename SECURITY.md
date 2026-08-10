# Security

## Reporting

Use **GitHub's private vulnerability reporting** on this repository
(Security → Report a vulnerability). It stays private until there is a fix.

Please do not open a public issue for anything that affects a running event.
Events are live for forty-eight hours and cannot be taken down while several
hundred people are inside a building.

## What matters most here

This software holds a roster of real people — often students, sometimes minors —
alongside the credentials that operate an event. The failures worth reporting
fastest are the ones that expose one of those.

**Credential separation is load-bearing.** Three kinds exist and are deliberately
unequal: an admin token that can do anything, station tokens that can only
record scans, and judge codes that can only submit their own scorecards. Twenty
volunteers carry station tokens on personal phones for two days. Anything that
lets one of those escalate is the highest-severity report this project can
receive.

**`BADGE_SECRET` is not the admin token, and must never become it.** Badges are
printed once and live for the whole event; deriving the signing key from a
rotatable credential invalidates every badge the moment it rotates. The code
refuses an unset secret rather than falling back — a fallback that silently
signs with the wrong key produces signatures that look right and are worthless.

**Signed links are the only credential participants hold.** A feedback link
authenticates a person without a password. Anything that lets one participant
forge another's link is a real finding, not a theoretical one.

## Deployment notes

- `ADMIN_TOKEN` and `BADGE_SECRET` must be independent values, and neither
  belongs in the repository, a screenshot, or a chat message.
- Station tokens are revocable individually. Revoke them at the end of an
  event rather than leaving twenty live credentials in circulation.
- `/api/signing-key` is public by design. It returns an HMAC of a fixed string,
  which identifies the key without revealing it; if you find a way to recover
  the key from it, that is a finding.

## Scope

Reports about a deployment you control (a misconfigured database, a leaked
token) are not vulnerabilities in this software, but tell us anyway if the
software made the mistake easy to make. That is a design bug and we would rather
fix it than document it.
