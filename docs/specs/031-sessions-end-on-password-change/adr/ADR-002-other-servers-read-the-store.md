# ADR-002 — The other servers read the marks from the store

**Context.** Servers sharing a PostgreSQL users store keep a users cache each. FR-8: 5 seconds, also after a
connection problem.

**Decision.** With PostgreSQL every server reads `username, session` every 2 s and reloads the users whose mark differs
or that are gone. And before refusing a token that doesn't match its cache, a server reads that user from the store:
a session just started on another server is accepted at once.

**Rejected.** *NOTIFY on `fuxa_project`, as for the security settings*: a notice sent while the listener is down, or has
a dead connection it hasn't noticed, is lost, so the reading would be needed anyway. One small query every 2 s is
cheaper than two mechanisms.

**Consequence.** The reload also applies the groups and roles of *that* user. Other permission changes keep applying
only on the server where they are made (known limitation, not in this spec).
