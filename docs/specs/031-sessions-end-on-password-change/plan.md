# Plan 031 — Sessions end when the password changes

Status: approved with the PRD (2027-01-01).

## Approach

Every user gets a **session mark** in the users store: a random value, replaced when the password is set. The tokens
carry the mark they were signed with; a token whose mark is not the user's current one belongs to an ended session.

| Part | Change |
|---|---|
| `runtime/users/usrstorage.js` | column `session` of `users`, written with a password and for a new user |
| `runtime/users/index.js` | the mark in the users cache, `onSessionEnd` listeners, `loadUser` / `syncSessions` from the store |
| `api/jwt-helper.js` | the claim `ses`, checked by `decode` and, with the store, by the asynchronous checks |
| `api/auth`, `api/users` | the mark in the access and refresh tokens; a new session for the own password |
| `runtime/index.js` | the open sockets of an ended session become guests and are told `session-ended` |
| `integrations/node-red`, `main.js` | Node-RED WebSockets closed; webcam snapshots use the same check |
| client | `session-ended` signs out; the own password change takes the new token; a hint in the user dialog |

## Decisions

* [ADR-001](adr/ADR-001-session-mark-in-the-users-store.md): a random mark per user, not a date or a list of tokens.
* [ADR-002](adr/ADR-002-other-servers-read-the-store.md): the other servers read the marks every 2 s, no notification.

## Risks

* A server wrongly refusing a **new** token because its cache is old: on a mismatch the store is read before refusing.
* Servers of an older version on the same store don't check the mark: update all of them (documented).
