/**
 * The users store in use and the security settings stored with it (docs/specs/006-security-in-project-store): the tokens
 * are valid only for that store, a change of store or of secret signs out the clients.
 */

'use strict';

const Events = require('../events');

/**
 * @param {*} ctx runtime context (see runtime/index.js): settings, logger, api, live, users
 */
function create(ctx) {
    let usersStoreKey = null;       // users.storeKey(): SQLite file or PostgreSQL database and schema

    /**
     * Apply the security settings stored with the users (PostgreSQL), or store this server's when there are none.
     * A change initializes the authentication again; security turned on or a new secret signs out the signed in users.
     * Errors are logged: the current values stay. Resolve the sync result or null
     * @param {*} reason for the log
     */
    async function _syncSecurity(reason) {
        if (typeof ctx.users.syncSecurity !== 'function') {
            return null;
        }
        try {
            const result = await ctx.users.syncSecurity();
            if (result && result.source === 'seeded') {
                ctx.logger.info(`runtime: security settings stored with the users (${reason})`, true);
            }
            if (result && result.changed) {
                ctx.logger.info(`runtime: security settings of the users store applied (${reason})`, true);
                if (ctx.api && typeof ctx.api.reloadAuth === 'function') {
                    ctx.api.reloadAuth();
                }
                if (result.signOut) {
                    signOutUsers();
                }
            }
            return result;
        } catch (err) {
            ctx.logger.error(`runtime: security settings sync failed (${reason}): ${err && err.message ? err.message : err}`);
            return null;
        }
    }

    /**
     * Store the security settings with the users (PostgreSQL), see docs/specs/006-security-in-project-store
     */
    function saveSecurity() {
        return typeof ctx.users.saveSecurity === 'function' ? ctx.users.saveSecurity() : Promise.resolve(false);
    }

    /**
     * The signed in clients must sign in again (security turned on, new secret): told and disconnected
     */
    function signOutUsers() {
        if (!ctx.settings || !ctx.settings.secureEnabled) {
            return 0;
        }
        const count = ctx.live.signOutAuthenticated(Events.IoEventTypes.USERS_STORE_CHANGED);
        ctx.logger.info(`runtime: ${count} signed in client(s) must sign in again`, true);
        return count;
    }

    function _usersStoreKey() {
        try {
            return typeof ctx.users.storeKey === 'function' ? ctx.users.storeKey(ctx.settings) : null;
        } catch (err) {
            ctx.logger.error(`runtime: users store key failed ${err}`);
            return null;
        }
    }

    /**
     * The tokens are of the users store in use: return true when it replaced another one
     */
    function _setTokensUsersStore(key) {
        if (key && ctx.api && ctx.api.authJwt && typeof ctx.api.authJwt.setUsersStore === 'function') {
            return ctx.api.authJwt.setUsersStore(key);
        }
        return false;
    }

    /**
     * The users store changed (project storage switched to another database): the signed in users were of the
     * previous store, they must sign in again with the users of this one (their tokens are no longer valid)
     */
    function _signOutUsersOfOtherStore() {
        if (!ctx.settings || !ctx.settings.secureEnabled) {
            return;
        }
        const count = ctx.live.signOutAuthenticated(Events.IoEventTypes.USERS_STORE_CHANGED);
        ctx.logger.info(`runtime: users store changed, ${count} signed in client(s) must sign in again`, true);
    }

    /**
     * The users store is open: the tokens are of this store, its security settings are applied
     */
    async function onStoreOpen() {
        usersStoreKey = _usersStoreKey();
        _setTokensUsersStore(usersStoreKey);
        // the security settings of the users store, before the server listens (docs/specs/006-security-in-project-store)
        await _syncSecurity('start');
    }

    /**
     * The users store can change with the project storage (PostgreSQL / SQLite, another database or schema)
     */
    async function applyStoreChange() {
        const usersStoreKeyNow = _usersStoreKey();
        if (usersStoreKey !== usersStoreKeyNow) {
            usersStoreKey = usersStoreKeyNow;
            await ctx.users.reload();
            await _syncSecurity('users store changed');
            if (_setTokensUsersStore(usersStoreKey)) {
                _signOutUsersOfOtherStore();
            }
        }
    }

    return {
        onStoreOpen: onStoreOpen,
        applyStoreChange: applyStoreChange,
        syncSecurity: _syncSecurity,
        saveSecurity: saveSecurity,
        signOutUsers: signOutUsers
    };
}

module.exports = { create };
