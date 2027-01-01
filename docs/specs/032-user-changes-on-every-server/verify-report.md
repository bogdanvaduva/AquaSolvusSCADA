# Verification report 032 — User changes apply on every server

Date: 2027-01-01. Status: every criterion has evidence; **waiting for the approval of the project owner**.

Tests: **P** `server/test/authorization/usersSyncPostgres.test.js` (two servers on one PostgreSQL schema, the second with
the real live channel), **N** `sessionEnd.test.js` "AC-3" (Node-RED WebSocket), **E** two real servers on one PostgreSQL
store, by hand-run script.

| AC | Evidence | Result |
|---|---|---|
| AC-1 | P "AC-1, AC-2, AC-4"; E: administrator request refused after 1.8 s, the heartbeat still renews the token | pass |
| AC-2 | P, same test: project access granted on the open page; E: promoted again after 2.0 s | pass |
| AC-3 | P "AC-3" | pass |
| AC-4 | P "AC-1, AC-2, AC-4": the third user's page gets no new project access | pass |
| AC-5 | P "AC-5", "a user without groups ... not read again and again" | pass |
| AC-6 | P "AC-6" | pass |
| AC-7 | Server suite 2354 passing, 1 pending, 0 failing with PostgreSQL and Redis; client 324 passing, 0 failing | pass |

FR-1 Node-RED: N (an open connection closes when its user is no longer administrator). FR-3: P "FR-3". FR-7: P and E, log line.

One test of spec 031 expected that new groups are not read by the other server, and now expects that they are.

## Notes

* A user who loses the administrator rights while on an administrator page is signed out by that page at its next request:
  the API answers 401 to it and the client signs out on a 401. So it was already on a single server.
* Not tested: the scaled mode on a real cluster (its front servers use the same reading), Node-RED itself.
