# ADR-001 — A random session mark per user, in the users store

**Context.** The tokens are signed and not stored: the server can't withdraw one. It needs something to compare.

**Decision.** `users.session` holds a random value, replaced when a password is set; the tokens carry it (`ses`).
Rows of older versions have none, and a token without the claim matches them: the update signs nobody out (FR-10).
A new user always gets a mark, so a removed and created again name doesn't match the old tokens (FR-7).

**Rejected.**
* *Date of the change against `iat`*: `iat` has a resolution of one second (AC-4 would fail) and the clocks of several
  servers differ.
* *A counter*: starts again when a user is removed and created.
* *A list of withdrawn tokens or of sessions*: every token must be known, and the heartbeat renews them.
* *A hash of the password hash*: no column needed, but it puts data derived from the password in the tokens.
