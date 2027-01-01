# Data model 031

## Table `users` (SQLite `users.fuxap.db`, PostgreSQL schema of the project store)

| Column | Type | Meaning |
|---|---|---|
| `session` | TEXT, null | Session mark: 12 random characters. Null: a user of an older version whose password has not been set since. |

Added at the start if missing. On PostgreSQL the column is looked up first, so that only the first start needs the owner
of the table. Copied with the users from SQLite to PostgreSQL. Never returned by `GET /api/users`.

## Tokens (access and refresh)

| Claim | Meaning |
|---|---|
| `ses` | Session mark of the user at the sign-in. Not present: null. |

The guest token has none and is not checked.

## Socket event (server → client)

`session-ended` `{}`: the session of this connection ended; the connection continues as guest.
