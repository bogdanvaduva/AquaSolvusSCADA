/*
* Users manager: read, write, add, remove, ... and save 
*/

'use strict';

const usrstorage = require('./usrstorage');
const securityStore = require('./security-store');

const version = '1.00';
var settings;                   // Application settings
var logger;                     // Application logger
var usersMap;                   // User map for permission
var sessionListeners = [];      // Callbacks called with the username when its sessions ended (new password or removed)
var usersSyncTimer = null;        // reads the user changes of the other servers of a PostgreSQL users store
var usersSyncing = false;
var usersSyncFailed = false;  // logged once
const USERS_SYNC_MS = 2000;
var changeListeners = [];       // Callbacks called with the username when its permission changed or it was removed

/**
 * Init Users resource
 * @param {*} _settings 
 * @param {*} log 
 */
function init(_settings, log) {
    settings = _settings;
    logger = log;
    usersMap = new Map();

    // Init Users database
    return new Promise(function (resolve, reject) {
        usrstorage.init(settings, logger).then(result => {
            logger.info('users.usrstorage-init successful!', true);
            if (result) {
                // after the cache is loaded: the permission checks read it
                _loadUsers().then(resolve);
            } else {
                usrstorage.setDefault().then(result => {
                    logger.info('users.usrstorage-set-default successful!', true);
                    _loadUsers().then(resolve);
                }).catch(function (err) {
                    logger.error(`users.usrstorage.set-default failed! ${err}`);
                    resolve();
                });
            }
        }).catch(function (err) {
            logger.error(`users.usrstorage-init failed ${err}`);
            reject(err);
        });
    });
}

/**
 * Re-bind the users store (the backend can change with the project storage: PostgreSQL / SQLite)
 * and reload the users cache
 */
function reload() {
    return usrstorage.init(settings, logger).then(result => {
        if (!result) {
            return usrstorage.setDefault().catch(function (err) {
                logger.error(`users.usrstorage.set-default failed! ${err}`);
            });
        }
    }).then(() => _loadUsers()).catch(function (err) {
        logger.error(`users.usrstorage-init failed ${err}`);
        throw err;
    });
}

/**
 * Key of the users store in use (or of the one of _settings): changes when the users are in another store
 * @param {*} _settings
 */
function storeKey(_settings) {
    return usrstorage.storeKey(_settings || settings);
}

/**
 * Apply the security settings stored with the users (PostgreSQL), or store the current ones when there are none
 * (docs/specs/006-security-in-project-store). Resolve { source, changed, signOut }
 */
function syncSecurity() {
    return securityStore.sync(settings, usrstorage);
}

/**
 * Store the current security settings with the users (PostgreSQL): resolve false with SQLite
 */
function saveSecurity() {
    return securityStore.save(settings, usrstorage);
}

/**
 * Get the users list
 */
function getUsers(user) {
    return new Promise(function (resolve, reject) {
        usrstorage.getUsers(user).then(drows => {
            if (drows.length > 0) {
                resolve(drows);
            } else {
                resolve();
            }
        }).catch(function (err) {
            logger.error(`users.usrstorage-get-users-list failed! ${err}`);
            reject(err);
        });
    });
}

/**
 * Set the user
 */
function setUsers(query) {
    return new Promise(function (resolve, reject) {
        if (query.username) {
            const groups = settings.userRole && (query.groups === null || query.groups === undefined)
                ? 0
                : query.groups;
            usrstorage.setUser(query.username, query.fullname, query.password, groups, query.info).then(async (result) => {
                let info = {};
                try {
                    if (query.info !== undefined && query.info !== null && query.info !== '') {
                        info = typeof query.info === 'string' ? JSON.parse(query.info) : query.info;
                    }
                } catch (err) {
                    logger.warn(`users.set-users invalid info for ${query.username}, using empty info`);
                }
                const session = result ? result.session : undefined;
                if (session === undefined && !usersMap.has(query.username)) {
                    await loadUser(query.username);     // created by another server: its session mark is in the store
                }
                _setUserCache(query.username, { info: info, groups: groups, session: session });
                resolve();
            }).catch(function (err) {
                logger.error(`users.usrstorage-set-users failed! ${err}`);
                reject(err);
            });
        } else {
            reject();
        }
    });
}

/**
 * Remove the user
 */
function removeUsers(username) {
    return new Promise(function (resolve, reject) {
        if (username) {
            usrstorage.removeUser(username).then(() => {
                _setUserCache(username, null);
                resolve();
            }).catch(function (err) {
                logger.error(`users.usrstorage-remove-users failed! ${err}`);
                reject(err);
            });
        } else {
            reject();
        }
    });
}

/**
 * Get the roles list
 */
function getRoles() {
    return new Promise(function (resolve, reject) {
        usrstorage.getRoles().then(drows => {
            var roles = [];
            for (var id = 0; id < drows.length; id++) {
                roles.push(JSON.parse(drows[id].value));
            }
            resolve(roles);
        }).catch(function (err) {
            logger.error(`users.usrstorage-get-roles-list failed! ${err}`);
            reject(err);
        });
    });
}

/**
 * Set the role
 */
function setRoles(query) {
    return new Promise(function (resolve, reject) {
        if (query && query.length) {
            usrstorage.setRoles(query).then(() => {
                resolve();
            }).catch(function (err) {
                logger.error(`users.usrstorage-set-role failed! ${err}`);
                reject(err);
            });
        } else {
            reject();
        }
    });
}

/**
 * Remove the role
 */
function removeRoles(roles) {
    return new Promise(function (resolve, reject) {
        if (roles && roles.length) {
            usrstorage.removeRoles(roles).then(() => {
                const roleIds = new Set(roles.map(role => role.id));
                for (const [username, user] of usersMap) {
                    if (Array.isArray(user.info?.roles)) {
                        _setUserCache(username, {
                            info: Object.assign({}, user.info, {
                                roles: user.info.roles.filter(roleId => !roleIds.has(roleId))
                            }),
                            groups: user.groups
                        });
                    }
                }
                resolve();
            }).catch(function (err) {
                logger.error(`users.usrstorage-remove-role failed! ${err}`);
                reject(err);
            });
        } else {
            reject();
        }
    });
}

/**
 * Find the user
 */
function findOne(user) {
    return new Promise(function (resolve, reject) {
        usrstorage.getUsers(user).then(drows => {
            if (drows.length > 0) {
                resolve(drows);
            } else {
                resolve();
            }
        }).catch(function (err) {
            logger.error(`users.usrstorage-find-user failed! ${err}`);
            reject(err);
        });
    });
}

/**
 * Return user info with permission { roles, groups } and session mark
 * @param {*} username 
 * @returns 
 */
function getUserCache(username) {
    return usersMap.get(username);
}

/**
 * Read a user that is not in the cache from the store (created by another server of a shared
 * PostgreSQL users store) or whose session mark is another one (password set on another server) and keep it
 * in the cache. Resolve the cached user or undefined
 */
function loadUser(username) {
    return usrstorage.getUsers({ username: username }).then(rows => {
        const row = username && rows && rows[0];
        if (!row) {
            if (usersMap.has(username)) {
                _setUserCache(username, null);      // removed by another server
            }
            return undefined;
        }
        const user = { info: _parseInfo(row.info), groups: row.groups, session: row.session || null };
        if (usersMap.has(row.username)) {
            _setUserCache(row.username, user);
        } else {
            usersMap.set(row.username, user);
        }
        return usersMap.get(row.username);
    });
}

/**
 * Register a callback called with the username when its sessions ended: a new password was set or it was removed
 * (docs/specs/031-sessions-end-on-password-change). Called before the onUserChange callbacks
 */
function onSessionEnd(callback) {
    if (typeof callback === 'function') {
        sessionListeners.push(callback);
    }
}

/**
 * Apply the user changes of the other servers of a PostgreSQL users store: the cached users with another session mark
 * (new password), other groups or roles, or that are gone, are read again. Resolve the number of users read
 * (docs/specs/031-sessions-end-on-password-change, 032-user-changes-on-every-server)
 */
async function syncUsers() {
    if (usersSyncing || !usersMap) {
        return 0;
    }
    usersSyncing = true;
    let count = 0;
    try {
        const rows = await usrstorage.getUsersState();
        if (rows) {
            const stored = new Map(rows.map(row => [row.username, row]));
            for (const [username, user] of Array.from(usersMap)) {
                const row = stored.get(username);
                const rights = _permissionOf(user);
                if (!row || (row.session || null) !== (user.session || null) ||
                    _permissionOf({ groups: row.groups, info: _parseInfo(row.info) }) !== rights) {
                    const current = await loadUser(username);
                    count++;
                    if (current && _permissionOf(current) !== rights) {
                        logger.info(`users: rights of user '${username}' updated, changed by another server`, true);
                    }
                }
            }
        }
        usersSyncFailed = false;
    } catch (err) {
        if (!usersSyncFailed) {
            logger.warn(`users: the user changes of the other servers can't be read, retry every ${USERS_SYNC_MS / 1000}s: ${err && err.message || err}`);
        }
        usersSyncFailed = true;
    } finally {
        usersSyncing = false;
    }
    return count;
}

/**
 * Run syncUsers periodically (it does nothing with the SQLite users store)
 */
function startUsersSync() {
    if (!usersSyncTimer) {
        usersSyncTimer = setInterval(syncUsers, USERS_SYNC_MS);
        usersSyncTimer.unref();
    }
}

function stopUsersSync() {
    clearInterval(usersSyncTimer);
    usersSyncTimer = null;
}

/**
 * Register a callback called with the username when its permission (groups, roles) changed or it was removed
 */
function onUserChange(callback) {
    if (typeof callback === 'function') {
        changeListeners.push(callback);
    }
}

/**
 * Rights of a user (groups and roles) as text, to compare them
 */
function _permissionOf(user) {
    return user ? JSON.stringify([user.groups, (user.info && user.info.roles) || []]) : null;
}

/**
 * Set (or remove with null) a user of the cache and tell the listeners when its sessions ended and when its
 * permission changed. A user without session keeps the mark of the cache
 */
function _setUserCache(username, user) {
    const cached = usersMap.get(username);
    const before = _permissionOf(cached);
    if (user && user.session === undefined) {
        user.session = (cached && cached.session) || null;
    }
    if (user) {
        usersMap.set(username, user);
    } else {
        usersMap.delete(username);
    }
    if (cached && (!user || (cached.session || null) !== (user.session || null))) {
        _callListeners(sessionListeners, username);
    }
    if (before !== _permissionOf(user)) {
        _callListeners(changeListeners, username);
    }
}

function _callListeners(listeners, username) {
    listeners.forEach(callback => {
        try {
            callback(username);
        } catch (err) {
            logger.error(`users.user-change listener failed! ${err}`);
        }
    });
}

/**
 * OpenID Connect: user linked to the subject (or undefined)
 */
function getUserByOidcSub(sub) {
    return usrstorage.getUserByOidcSub(sub);
}

/**
 * OpenID Connect: subject linked to the user (or null)
 */
function getOidcSub(username) {
    return usrstorage.getOidcSub(username);
}

/**
 * OpenID Connect: link the subject to an existing user
 */
function linkOidcSub(username, sub) {
    return usrstorage.linkOidcSub(username, sub);
}

/**
 * OpenID Connect: create the user (without password) and add it to the permission cache
 * @param {*} user { username, fullname, groups, info, oidcSub }
 */
function createOidcUser(user) {
    return usrstorage.createOidcUser(user).then((result) => {
        _setUserCache(user.username, { info: _parseInfo(user.info), groups: user.groups, session: result ? result.session : undefined });
    });
}

/**
 * OpenID Connect: update groups and info of the linked user and the permission cache
 */
function setOidcUserPermissions(username, sub, groups, info) {
    return usrstorage.setOidcUserPermissions(sub, groups, info).then(() => {
        _setUserCache(username, { info: _parseInfo(info), groups: groups });
    });
}

function _parseInfo(info) {
    try {
        return JSON.parse(info);
    } catch (e) {
        return null;
    }
}

function _loadUsers() {
    return getUsers().then(users => {
        // a new cache: the users of a previous users store must not stay
        const loaded = new Map();
        for (var id = 0; id < (users || []).length; id++) {
            try {
                const info = JSON.parse(users[id].info);
                loaded.set(users[id].username, { info: info, groups: users[id].groups, session: users[id].session || null });
            } catch (e) {
                logger.error(`users.usrstorage-loadUsers failed! ${e}`);
            }
        }
        usersMap = loaded;
    }).catch(function (err) {
        logger.error(`users.usrstorage-loadUsers failed! ${err}`);
    });
}

module.exports = {
    init: init,
    reload: reload,
    storeKey: storeKey,
    syncSecurity: syncSecurity,
    saveSecurity: saveSecurity,
    getUsers: getUsers,
    setUsers: setUsers,
    removeUsers: removeUsers,
    getRoles: getRoles,
    setRoles: setRoles,
    removeRoles: removeRoles,
    findOne: findOne,
    getUserCache: getUserCache,
    loadUser: loadUser,
    onUserChange: onUserChange,
    onSessionEnd: onSessionEnd,
    syncUsers: syncUsers,
    startUsersSync: startUsersSync,
    stopUsersSync: stopUsersSync,
    getUserByOidcSub: getUserByOidcSub,
    getOidcSub: getOidcSub,
    linkOidcSub: linkOidcSub,
    createOidcUser: createOidcUser,
    setOidcUserPermissions: setOidcUserPermissions
};
