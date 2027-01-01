# PRD 031 — Sessions end when the password changes

Status: approved by the project owner on 2027-01-01, with both decisions of §7 and the go-ahead for all the phases
("yes, approved, go straight through to the finished code").

## 1. Why

Changing a password today only affects the next sign-in. Everyone already signed in as that user stays signed in, and
an open browser renews its session by itself, so it can stay signed in without limit. Changing the password of an
account whose password leaked, or that a former employee still uses, does not lock that person out. The only way
is to remove the user or change the server's token secret, which signs out everybody.

## 2. What

When the password of a user changes, every session opened with the old password ends. The user signs in again with the
new one.

A **session** is every way a signed-in user stays signed in: the browser's sign-in, its automatic renewal, the
"refresh-cookie sign-in", the live connection of the views and the editor, and the access to the Node-RED editor.

## 3. Functional requirements

| FR | Requirement |
|---|---|
| FR-1 | Setting a new password for an existing user ends all the sessions of that user. |
| FR-2 | An ended session can't read or write anything as that user, and can't be renewed. It has only the rights of a guest until somebody signs in. |
| FR-3 | An open page of an ended session is told at once: it signs out as with **Sign out**, and live values stop arriving with the user's rights. |
| FR-4 | The administrator who changes **their own** password stays signed in in the browser where they did it; their other sessions end. |
| FR-5 | Saving a user **without** a new password (name, groups, roles, start view) ends nothing. Permission changes keep working as today. |
| FR-6 | Sessions of other users are not touched. |
| FR-7 | Removing a user ends their sessions too, and they stay ended if a user with the same name is created later. |
| FR-8 | When several servers share the users (PostgreSQL), the sessions end on all of them: a request is refused within 5 seconds, and open pages on the other servers are signed out within the same time. A server that was off or cut off at that moment applies it when it is back. |
| FR-9 | The ended sessions stay ended after a server restart. |
| FR-10 | Installing this version signs nobody out. |
| FR-11 | The server log records whose sessions were ended and how many live connections were ended, never the password. |
| FR-12 | The user dialog says that a new password signs the user out everywhere. |
| FR-13 | The docs (Settings, High Availability, Code-Architecture), SECURITY.md, CHANGELOG and Known limitations are updated. |

## 4. Non-goals

* Users changing their own password: only administrators can set passwords, as today.
* A list of the open sessions, or a "sign out everywhere" button without changing the password.
* API keys: they don't depend on a user's password and keep working.
* Passwords of the identity provider (single sign-on): AquaSolvusSCADA is not told when they change.
* Installations without authentication (`secureEnabled` off): there are no sessions to end.

## 5. Acceptance criteria

| AC | Given / When / Then |
|---|---|
| AC-1 | Given Bob signed in in two browsers, when an administrator sets a new password for Bob, then both pages sign out and a request with either old session is refused or handled as a guest. |
| AC-2 | Given an old session of Bob, when it tries to renew itself (automatic renewal and refresh cookie), then it gets no new session. |
| AC-3 | Given an old session of an administrator, when its Node-RED access is used after the password change, then it is refused. |
| AC-4 | Given Bob's password was just changed, when Bob signs in with the new password, even within the same second, then the new session works and stays. |
| AC-5 | Given an administrator signed in in browsers A and B, when they change their own password in A, then A keeps working and B signs out. |
| AC-6 | Given Bob signed in, when only his groups, roles or name are saved, then he stays signed in and the new permissions apply. |
| AC-7 | Given Bob and Ana signed in, when Bob's password changes, then Ana's session, live values and editor are not interrupted. |
| AC-8 | Given Bob signed in, when he is removed and a new user "Bob" is created, then the old session does not work. |
| AC-9 | Given two servers on one PostgreSQL store and Bob signed in on the second, when his password is changed on the first, then within 5 seconds the second refuses his old session and signs out his page. |
| AC-10 | Given the second server was off during the change, when it starts, then it refuses Bob's old session. |
| AC-11 | Given users signed in on the previous version, when the server is updated, then their sessions keep working until their normal end. |
| AC-12 | The existing authentication, socket, single sign-on and Node-RED tests stay green, on SQLite and on PostgreSQL. |

## 6. Effect to know about

A wall panel or operator station left signed in with an account goes to the sign-in page (or to the guest view) when
that account's password is changed: somebody has to sign in on it again. This is intended; give unattended panels
their own account.

## 7. Decisions confirmed with the approval

1. **Own password** (FR-4): the administrator stays signed in where they made the change. (The stricter
   choice was to sign them out there too.)
2. **Removed users** (FR-7): included, since otherwise a removed and re-created user name would revive the old sessions.
