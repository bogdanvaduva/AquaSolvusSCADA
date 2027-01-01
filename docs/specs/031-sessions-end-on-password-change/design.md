# Design 031 — Sessions end when the password changes

## 1. Users store and cache

* `usrstorage.setUser` writes a new mark with a password and for a new user, and resolves `{ session }` (undefined when
  the mark was kept). `setDefault` and `createOidcUser` write one. `getSessions()` (since spec 032 `getUsersState()`) resolves `[{ username, session }]`,
  or null unless PostgreSQL is bound.
* `users` cache entries are `{ info, groups, session }`. When the mark of a cached user changes, or the user is removed,
  the callbacks of `onSessionEnd(fn)` are called **before** those of `onUserChange`.
* `loadUser(name)` reads the row and updates the cache through the same path (a user gone from the store leaves it).
* `syncSessions()` (since spec 032 `syncUsers()`) compares the cache with `getSessions()`; `startSessionSync()` runs it every 2 s. A failure is logged
  once, until it works again.

## 2. Tokens (`api/jwt-helper.js`)

* `setSessionSource({ get, load })` is given by the runtime. Without a source the mark is not checked (gateway, tests).
* `decode(token)` (synchronous) throws an error with `code: 'session-ended'` and `decoded` when the user is not in the
  cache or has another mark.
* `decodeCurrent(token)` (asynchronous), and so `verifyToken`, `requireAuth` and `verifyAndDecode`: on that error read
  the user from the store and check once more. The store can't be read: refused.
* `getNewTokenFromRequest` keeps the mark of the token that made the request.

## 3. REST

* `/api/signin`, single sign-on: the mark of the user's row. `/api/refresh` compares the cookie's mark with the row.
* `POST /api/users` with a password for the signed-in user itself (not with an API key) answers `{ token }`, a token of the
  new session, and sets a new refresh cookie when these are in use. Otherwise the answer is empty, as before.

## 4. Live connections

* A socket keeps `userSession`. At the end of a session every socket of the user with another mark gets
  `session-ended`, becomes guest and its project access is checked again.
* A socket that connects with a token that doesn't match waits as guest for the store, then gets its user or
  `session-ended`.
* Node-RED WebSockets are remembered with their token and closed when it no longer decodes.

## 5. Client

* `session-ended` → `AuthService.sessionEnded()`: the local sign-out and reload, without `/api/signout`, which would
  delete the refresh cookie that another tab of the browser may just have renewed.
* `UserService.setUser` with the own user and a password: while the request runs `session-ended` and `401` are ignored;
  then the new token is taken (the socket reconnects with it), or on an error a `session-ended` received is applied.
* A `401` for a request sent with an earlier token than the current one doesn't sign out.
* The user dialog shows a hint under the password of an existing user when security is on.
