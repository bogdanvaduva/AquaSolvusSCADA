# Tasks 031 — Sessions end when the password changes

## TASK-001 The mark in the users store and cache
* **Given** a store without the column, **when** the server starts, **then** the users are kept with a null mark.
* **Given** a user, **when** a password is set, **then** the mark changes and `onSessionEnd` is called; **when** only groups or
  name are saved, **then** neither happens.
* **Given** a removed user created again, **then** the mark differs. (FR-1, FR-5, FR-7, FR-9, FR-10)

## TASK-002 The mark in the tokens and the REST API
* **Given** an old token, **then** requests are handled as guest, the heartbeat and the refresh cookie give no new session.
* **Given** the own password, **then** the answer has a token that works. (FR-2, FR-4, AC-1, AC-2, AC-4, AC-5, AC-8, AC-11)

## TASK-003 Live connections and Node-RED
* **Given** open sockets, **then** those of the ended session get `session-ended` and only the rights of a guest, the others
  nothing. Node-RED's WebSocket closes. (FR-3, FR-6, FR-11, AC-3, AC-7)

## TASK-004 Other servers of a PostgreSQL store
* **Given** two servers, **then** the second refuses within 5 s, also when it was off, and accepts a new session at once.
  (FR-8, AC-9, AC-10)

## TASK-005 Client
* **Given** `session-ended`, **then** the page signs out; **given** the own password change, **then** it stays. (FR-3, FR-4, FR-12)

## TASK-006 Docs and verification (FR-13, AC-12)
