# Verification report 031 — Sessions end when the password changes

Date: 2027-01-01. Status: every criterion has evidence; approved by the project owner on 2027-01-01.

Tests: **A** `server/test/authorization/sessionEnd.test.js` (SQLite, real REST and sockets), **B**
`server/test/authorization/sessionEndPostgres.test.js` (two servers on one PostgreSQL schema), **C**
`client/test/session-ended.test.cjs`, **E** the built client in Chromium against real servers, by hand-run script: two
servers on one PostgreSQL store, and one server with the refresh-cookie sign-in.

| AC | Evidence | Result |
|---|---|---|
| AC-1 | A "AC-1, AC-2, AC-4, AC-7", "the open sockets of the user are told"; E: Bob's page signs out, old token 401 | pass |
| AC-2 | A, same test: renewal and `/api/refresh` refused, cookie deleted | pass |
| AC-3 | A "AC-3": the WebSocket closes, the old token gets 401. The HTTP gate uses the same check (`verifyAndDecode`) | pass |
| AC-4 | A: signed in right after the change, used and renewed | pass |
| AC-5 | A "AC-5"; C "the own password"; E: same browser not reloaded, the other one signed out | pass |
| AC-6 | A "AC-6, AC-8", "a password changes the session mark, the other fields do not" | pass |
| AC-7 | A "the others go on"; E: the administrators' pages not reloaded | pass |
| AC-8 | A "AC-6, AC-8"; B "AC-8, AC-10" | pass |
| AC-9 | B "AC-9" (about 2 s); E: Bob's page on the second server | pass |
| AC-10 | B "AC-8, AC-10", "a store that cannot be read"; A: after a restart | pass |
| AC-11 | A "a store of the previous version"; B "FR-10" | pass |
| AC-12 | Server suite 2346 passing, 1 pending, 0 failing with PostgreSQL and Redis; client 320 passing, 0 failing | pass |

Two older tests compared the exact content of a token and of a cached user, and now include the new field
(`oidcLogin`, `roleDeletionSecurity`).

## Not covered

* The Node-RED editor itself (the gate in front of it is tested, without Node-RED).
* The scaled mode on a real cluster: its front servers use the same store reading.

## Found, not part of this spec

Fixed afterwards, on the project owner's request (2027-01-01):

* With the refresh-cookie sign-in, reloading the browser on **Access → Users** shows an empty list (also before this change).
* Moving the users from SQLite to PostgreSQL doesn't copy the single sign-on link of a user (`oidc_sub` isn't read).
