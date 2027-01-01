# Plan and design 032 — User changes apply on every server

Status: approved with the PRD (2027-01-01). One document: no new module, table, message or setting, so no data model.

| Part | Change |
|---|---|
| `runtime/users/usrstorage.js` | `getUsersState()` (was `getSessions`) also reads `groups` and `info` |
| `runtime/users/index.js` | `syncUsers()` (was `syncSessions`) compares the rights too: groups and `info.roles`. A user that differs goes through `loadUser`, so through the same `onUserChange` listeners as a local change |
| `integrations/node-red` | an open WebSocket of a user who is no longer administrator is closed, also for a local change |

* The names changed because the reading is no longer only about sessions; `startUsersSync` / `stopUsersSync` likewise.
* Full name and start view are not compared: no server decides anything on its cached copy of them (AC-5).
* The reading is the one of spec 031 ADR-002 (every 2 s, no NOTIFY), for the reasons given there.
