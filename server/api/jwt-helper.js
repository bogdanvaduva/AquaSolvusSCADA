'use strict';

const jwt = require('jsonwebtoken');
const utils = require('../runtime/utils');

var secureEnabled = false;
// Runtime fallback secret used only when no persistent secret is configured.
var secretCode = utils.generateSecretCode();
var tokenExpiresIn = 60 * 60;   // 60 minutes
const adminGroups = [-1, 255];
// users store that signed in the users (hash of its location, see users.storeKey()): a token of another
// users store (the project storage switched to another database) is not valid, its user must sign in again
var usersStore = null;
var usersStoreChangedAt = 0;    // seconds: tokens without the claim issued before are not valid


// current session mark of the users { get(username) => cached user, load(username) => user of the store }: a token
// with another mark is of a session ended by a new password (docs/specs/031-sessions-end-on-password-change)
var sessionSource = null;
const SESSION_ENDED = 'session-ended';

function init(_secureEnabled, _secretCode, _tokenExpires) {
    secureEnabled = _secureEnabled;
    if (_secretCode) {
        secretCode = _secretCode;
    }
    if (_tokenExpires) {
        tokenExpiresIn = _tokenExpires;
    }
}

/**
 * Set the users store in use, return true when it replaces another one (the signed in users must sign in again)
 * @param {*} key users.storeKey()
 */
function setUsersStore(key) {
    const changed = usersStore !== null && !!key && key !== usersStore;
    if (changed) {
        usersStoreChangedAt = Math.floor(Date.now() / 1000);
    }
    if (key) {
        usersStore = key;
    }
    return changed;
}

/**
 * Set where the session marks of the users are read (the runtime's users), null: not checked
 * @param {*} source { get, load }
 */
function setSessionSource(source) {
    sessionSource = source;
}

/**
 * The token is of the current session of its user: false after a new password or when the user isn't known
 * @param {*} decoded
 */
function _isCurrentSession(decoded) {
    if (!sessionSource || !decoded || decoded.id === 'guest') {
        return true;
    }
    const user = sessionSource.get(decoded.id);
    return !!user && (user.session || null) === (decoded.ses || null);
}

/**
 * Claims to add to the token of a user: its session mark
 * @param {*} payload
 * @param {*} session
 */
function withSession(payload, session) {
    return session ? Object.assign({}, payload, { ses: session }) : payload;
}

/**
 * Claims to add to a signed token: the users store
 * @param {*} payload
 */
function withStore(payload) {
    return usersStore ? Object.assign({}, payload, { us: usersStore }) : payload;
}

/**
 * The decoded token is of the users store in use (the guest token is of every store)
 * @param {*} decoded
 */
function isOfUsersStore(decoded) {
    if (!decoded || decoded.id === 'guest') {
        return true;
    }
    if (decoded.us !== undefined) {
        return !usersStore || decoded.us === usersStore;
    }
    return !(usersStoreChangedAt && (decoded.iat || 0) < usersStoreChangedAt);
}

/**
 * Verify the token (signature, expiration, users store, session) and return its content, throw if not valid.
 * The session is checked with the users cache: the error has the code 'session-ended' and the content in decoded.
 * Where waiting is possible use decodeCurrent, this server may not know yet a session started on another one
 * @param {*} token
 * @param {*} options of jwt.verify
 */
function decode(token, options) {
    const decoded = jwt.verify(token, secretCode, options);
    if (!isOfUsersStore(decoded)) {
        throw new jwt.JsonWebTokenError('token of another users store');
    }
    // a refresh token is valid only for /api/refresh, not as an access token
    if (decoded && decoded.type === 'refresh') {
        throw new jwt.JsonWebTokenError('refresh token is not an access token');
    }
    if (!_isCurrentSession(decoded)) {
        const err = new jwt.JsonWebTokenError('the session has ended');
        err.code = SESSION_ENDED;
        err.decoded = decoded;
        throw err;
    }
    return decoded;
}

/**
 * As decode, but a session that is not the one of the users cache is checked with the users store before it is refused
 * @param {*} token
 * @param {*} options of jwt.verify
 */
async function decodeCurrent(token, options) {
    try {
        return decode(token, options);
    } catch (err) {
        if (err.code !== SESSION_ENDED || !sessionSource || !sessionSource.load) {
            throw err;
        }
        await sessionSource.load(err.decoded.id);
        return decode(token, options);
    }
}

function _verify(token, callback) {
    let decoded;
    try {
        decoded = decode(token);
    } catch (err) {
        if (err.code !== SESSION_ENDED) {
            return callback(err);
        }
        decodeCurrent(token).then(current => [null, current], error => [error]).then(result => callback(...result));
        return;
    }
    callback(null, decoded);
}

/**
 * Verify token
 * @param {*} token
 */
function verify (token) {
    return new Promise ((resolve, reject) => {
        _verify(token, (err) => {
            if (err) {
                console.error(`verify token error: ${err}`);
                reject(false);
            } else {
                resolve(true);
            }
        });
    });
}

function verifyAndDecode(token) {
    return new Promise((resolve, reject) => {
        _verify(token, (err, decoded) => {
            if (err) {
                console.error(`verify token error: ${err}`);
                reject(false);
            } else {
                resolve(decoded);
            }
        });
    });
}

/**
 * Verify WebAPI token (take from header)
 * @param {*} req
 * @param {*} res
 * @param {*} next
 */
function verifyToken (req, res, next) {
    let token = req.headers['x-access-token'];

    if (!token) {
        token = getGuestToken();
    }

    if (token) {
        _verify(token, (err, decoded) => {
            if (err) {
                req.userId = "guest";
                req.userGroups = ["guest"];
                req.isAuthenticated = false;
                return next();
            }
            req.userId = decoded.id;
            req.userGroups = decoded.groups;
            req.userSession = decoded.ses;
            req.isAuthenticated = true;
            return next();
        });
    } else {
        // notice that no token was provided...}
        req.userId = null;
        req.userGroups = null;
        return next();
    }
}

function requireAuth (req, res, next) {
    let token = req.headers['x-access-token'];

    if (!token) {
        return res.status(401).json({ error: "unauthorized_error", message: "Authentication required!" });
    }

    _verify(token, (err, decoded) => {
        if (err) {
            return res.status(401).json({ error: "unauthorized_error", message: "Invalid token!" });
        } else {
            req.userId = decoded.id;
            req.userGroups = decoded.groups;
            next();
        }
    });
}

function getNewTokenFromRequest(req) {
    if (!req.isAuthenticated) {
        return null;
    }

    // the session of the request's token: a password set meanwhile ends this one too
    return jwt.sign(withStore(withSession({
        id: req.userId,
        groups: req.userGroups
    }, req.userSession)), secretCode, {
        expiresIn: tokenExpiresIn
    });
}

function getGuestToken() {
    const token = jwt.sign({
            id: "guest",
            groups: ["guest"]
        },
        secretCode, {
            expiresIn: tokenExpiresIn
        });
    return token;
}

function isGuestUser(userId, userGroups) {
    if (userId === 'guest') {
        return true;
    }
    if (Array.isArray(userGroups) && userGroups.includes('guest')) {
        return true;
    }
    return false;
}

function haveAdminPermission(permission) {
    if (permission === null || permission === undefined) {
        return false;
    }
    if (adminGroups.indexOf(permission) !== -1) {
        return true;
    }
    return false;
}

function getTokenExpiresIn() {
    return tokenExpiresIn;
}

module.exports = {
    init: init,
    verify: verify,
    verifyAndDecode: verifyAndDecode,
    decode: decode,
    decodeCurrent: decodeCurrent,
    setSessionSource: setSessionSource,
    withSession: withSession,
    SESSION_ENDED: SESSION_ENDED,
    setUsersStore: setUsersStore,
    withStore: withStore,
    isOfUsersStore: isOfUsersStore,
    _resetUsersStore: () => { usersStore = null; usersStoreChangedAt = 0; sessionSource = null; },
    verifyToken: verifyToken,
    requireAuth: requireAuth,
    getNewTokenFromRequest: getNewTokenFromRequest,
    getGuestToken: getGuestToken,
    get secretCode() { return secretCode },
    get tokenExpiresIn() { return tokenExpiresIn },
    haveAdminPermission: haveAdminPermission,
    adminGroups: adminGroups,
    isGuestUser: isGuestUser
};
