# PRD 032 — User changes apply on every server

Status: approved by the project owner on 2027-01-01, with the go-ahead for all the phases.

## 1. Why

Several servers can share their users in one PostgreSQL store. New passwords and removed users apply on all of them within
seconds (spec 031). New groups and roles don't: the other servers keep the old ones until they restart. Somebody whose
administrator rights were taken away on one server is still an administrator on the others.

## 2. What

A change of a user's groups or roles, made on any server, applies on all the servers of the store within 5 seconds, as if
it had been made there.

## 3. Functional requirements

| FR | Requirement |
|---|---|
| FR-1 | New groups or roles of a user apply on every server of the store within 5 seconds: requests, open pages (live values, tag writes, project access) and the Node-RED access. |
| FR-2 | Deleting a role takes it away from its users on every server. |
| FR-3 | It works the same for changes made by single sign-on (groups computed at the login). |
| FR-4 | The user stays signed in: only a new password or a removal ends the sessions (spec 031). |
| FR-5 | Other users, and users saved without a change, notice nothing. |
| FR-6 | A server that was off, or cut off from the store, applies the changes when it is back. |
| FR-7 | The server log names the user whose rights were updated. |
| FR-8 | No setting to turn on. A single server, and SQLite, behave as before. |
| FR-9 | The known limitation is removed; Settings, High Availability, Code-Architecture and CHANGELOG are updated. |

## 4. Non-goals

* What an open page *shows* (buttons and menus by permission) is refreshed within a few minutes or at a reload, as today
  on a single server. The server refuses what is no longer allowed at once.
* Sharing what is not in the users store: API keys, recipes, the local settings of each server.
* Servers of an older version on the same store: they don't read the changes.

## 5. Acceptance criteria

| AC | Given / When / Then |
|---|---|
| AC-1 | Given two servers and an administrator signed in on the second, when the first makes them a viewer, then within 5 seconds the second refuses their administrator requests, also on the open page, and they stay signed in. |
| AC-2 | Given a viewer signed in on the second server, when the first gives them access to the project, then within 5 seconds the open page gets the live values. |
| AC-3 | Given a role used by a user, when it is deleted on the first server, then the second no longer grants it. |
| AC-4 | Given other users with open pages on the second server, when one user changes, then the others' connections and project access are not touched. |
| AC-5 | Given nothing changed, or only the full name or the start view, then no permission is computed again. |
| AC-6 | Given the second server could not read the store during the change, when it can again, then it applies it. |
| AC-7 | The existing tests stay green, on SQLite and on PostgreSQL. |

## 6. Approach (for the approval in one step)

Every server already reads the session marks of the users every 2 seconds (spec 031, ADR-002). The same query also reads
groups and roles, and a user that differs is read again and applied as a local change is. No new connection, message, table
or setting. The query returns a few hundred bytes per user; with very many users (thousands) it stays one small query.
