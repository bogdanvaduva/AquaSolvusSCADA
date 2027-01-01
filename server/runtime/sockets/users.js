/**
 * The user of a socket: set at the connection from its token, kept equal to the users cache, guest when its session ends
 * (docs/specs/031-sessions-end-on-password-change, 032).
 */

'use strict';

const Events = require('../events');

/**
 * @param {*} ctx runtime context (see runtime/index.js): settings, logger, api, live, users
 */
function create(ctx) {
    function isSocketWriteAuthorized(socket) {
        if (!ctx.settings || !ctx.settings.secureEnabled || ctx.settings.secureOnlyEditor) {
            return true;
        }
        return !!(socket && socket.isAuthenticated);
    }

    function isSocketAdminAuthorized(socket) {
        if (!ctx.settings || !ctx.settings.secureEnabled) {
            return true;
        }
        // same permission as the REST api: in role mode only the built-in admin, a legacy groups
        // value (e.g. 255) left on a role user is not admin
        return !!(socket && socket.isAuthenticated && ctx.api?.authJwt?.haveAdminPermission(getSocketPermission(socket)));
    }

    function isSocketLiveAdmin(socket) {
        if (!ctx.settings || !ctx.settings.secureEnabled) {
            return true;
        }
        return !!(socket && (socket.userId === 'admin' || ctx.api?.authJwt?.haveAdminPermission?.(socket.userGroups)));
    }

    /**
     * Permission of the socket user: -1 security off, roles (userRole) or the groups bitmask
     */
    function getSocketPermission(socket) {
        if (!ctx.settings || !ctx.settings.secureEnabled) {
            return -1;
        }
        if (ctx.settings.userRole && socket?.userId !== 'admin') {
            return ctx.users.getUserCache(socket?.userId);
        }
        return socket?.userGroups;
    }

    function _setSocketGuest(socket) {
        socket.userId = 'guest';
        socket.userGroups = ['guest'];
        socket.isAuthenticated = false;
        socket.tagsReadFilter = null;
    }

    /**
     * Set the socket permission from the current user (users cache), as the REST api does, not from the
     * groups of its token: called at the connection and at the user change, never on the socket events.
     * A removed user becomes guest.
     * @returns false when the user is not in the cache
     */
    function applySocketUser(socket) {
        const user = ctx.users.getUserCache(socket.userId);
        if (!user) {
            _setSocketGuest(socket);
            return false;
        }
        socket.userGroups = user.groups;
        // tag read filter computed again at the next values with the new permission
        socket.tagsReadFilter = null;
        return true;
    }

    /**
     * The user of a new socket is not in the cache, or its session is not the one of the cache: removed, a new password,
     * or created / signed in by another server of a shared PostgreSQL users store. Guest until the store answers; the
     * attach of the socket (live) waits for it. The client of an ended session is told.
     */
    async function _loadSocketUser(socket, username, token) {
        try {
            const user = await ctx.users.loadUser(username);
            if (!user) {
                socket.emit(Events.IoEventTypes.SESSION_ENDED, {});
                return;
            }
            const decoded = ctx.api.authJwt.decode(token);      // still valid: the users store can have changed meanwhile
            socket.userSession = decoded.ses || null;
            socket.userId = username;
            socket.isAuthenticated = true;
            applySocketUser(socket);
        } catch (err) {
            if (err && err.code === ctx.api.authJwt.SESSION_ENDED && err.code) {
                ctx.logger.info(`socket.io client ${socket.id}: the session of user '${username}' has ended`);
                socket.emit(Events.IoEventTypes.SESSION_ENDED, {});
                return;
            }
            ctx.logger.error(`socket.io client ${socket.id}: user '${username}' not loaded: ${err && err.message || err}`);
        }
    }

    /**
     * Check the token of a new socket and set its user.
     * @returns false when the token is refused: the socket is disconnected
     */
    function authenticateSocket(socket) {
        const query = (socket && socket.handshake && socket.handshake.query) ? socket.handshake.query : {};
        var token = query.token;
        if (!query.token || query.token === 'null') {
            token = ctx.api.authJwt.getGuestToken();
        }
        socket.userId = null;
        socket.userGroups = null;
        socket.isAuthenticated = !ctx.settings.secureEnabled;
        if (ctx.settings.secureEnabled) {
            try {
                let decoded, ended = false;
                try {
                    decoded = ctx.api.authJwt.decode(token);
                } catch (err) {
                    if (!err || !err.code || err.code !== ctx.api.authJwt.SESSION_ENDED) {
                        throw err;
                    }
                    ended = true;       // for the users cache: the store is read before it is refused
                    decoded = err.decoded;
                }
                socket.userSession = decoded.ses || null;
                socket.userId = decoded.id;
                socket.userGroups = decoded.groups;
                socket.isAuthenticated = decoded.id && decoded.id !== 'guest';
                if (ended) {
                    _setSocketGuest(socket);
                }
                if ((ended || (socket.isAuthenticated && !applySocketUser(socket))) && typeof ctx.users.loadUser === 'function') {
                    socket.liveReady = _loadSocketUser(socket, decoded.id, token);
                }
                if (!ctx.settings.secureOnlyEditor) {
                    ctx.logger.info(`Client connected with ${socket.isAuthenticated ? 'authenticated token' : 'guest access'}`);
                }
            } catch (error) {
                ctx.logger.error(`Token error: ${error}`);
                socket.disconnect();
                return false;
            }
        }
        return true;
    }

    /**
     * The permission of a user changed or the user was removed: applied to its open sockets, whose access
     * to the project is checked again
     * @param {*} username
     */
    function onUserChange(username) {
        if (!ctx.settings?.secureEnabled || !username) {
            return;
        }
        ctx.live.forEachSocketOfUser(username, (socket) => {
            applySocketUser(socket);
            ctx.live.attach(socket);
            ctx.logger.info(`socket.io client ${socket.id}: permission updated for changed user '${username}'`);
        });
    }

    /**
     * A new password was set for the user, or it was removed: its open sockets of an earlier session are told and
     * become guests, their access to the project is checked again (docs/specs/031-sessions-end-on-password-change)
     * @param {*} username
     */
    function onSessionEnd(username) {
        if (!ctx.settings?.secureEnabled || !username) {
            return;
        }
        const user = ctx.users.getUserCache(username);
        let count = 0;
        ctx.live.forEachSocketOfUser(username, (socket) => {
            if (user && (user.session || null) === (socket.userSession || null)) {
                return;
            }
            count++;
            socket.emit(Events.IoEventTypes.SESSION_ENDED, {});
            _setSocketGuest(socket);
            ctx.live.attach(socket);
        });
        ctx.logger.info(`runtime: sessions of user '${username}' ended (${user ? 'new password' : 'user removed'}), ${count} live connection(s) ended`, true);
    }

    return {
        authenticateSocket: authenticateSocket,
        isSocketWriteAuthorized: isSocketWriteAuthorized,
        isSocketAdminAuthorized: isSocketAdminAuthorized,
        isSocketLiveAdmin: isSocketLiveAdmin,
        getSocketPermission: getSocketPermission,
        onUserChange: onUserChange,
        onSessionEnd: onSessionEnd
    };
}

module.exports = { create };
