'use strict';

/**
 * The users of one server of a PostgreSQL store shared by several (specs 031, 032): its own copy of the users, users
 * storage and token modules, so that several servers run in one test process.
 */

const jwt = require('jsonwebtoken');

function loadModules() {
    const files = ['../../runtime/users', '../../runtime/users/usrstorage', '../../api/jwt-helper'].map(f => require.resolve(f));
    const saved = files.map(f => require.cache[f]);
    files.forEach(f => delete require.cache[f]);
    const [users, storage, authJwt] = files.map(f => require(f));
    files.forEach((f, i) => { saved[i] ? require.cache[f] = saved[i] : delete require.cache[f]; });
    return { users, storage, authJwt };
}

/**
 * @param {*} options { url, schema, dir, secret }
 * @returns {Promise<*>} { users, storage, authJwt, settings, token(name), ended, changed (usernames), infos, warnings, close() }
 */
async function startUsersServer({ url, schema, dir, secret }) {
    const server = Object.assign(loadModules(), { ended: [], changed: [], infos: [], warnings: [] });
    const at = new URL(url);
    const postgres = {
        host: at.hostname, port: Number(at.port) || 5432, database: at.pathname.slice(1),
        user: decodeURIComponent(at.username), password: decodeURIComponent(at.password), schema
    };
    const logger = { info: m => server.infos.push(m), warn: m => server.warnings.push(m), error() {} };
    server.settings = { workDir: dir, secureEnabled: true, storage: { type: 'postgres', postgres } };
    await server.users.init(server.settings, logger);
    server.authJwt.init(true, secret, 60);
    server.authJwt.setSessionSource({ get: server.users.getUserCache, load: server.users.loadUser });
    server.users.onSessionEnd(name => server.ended.push(name));
    server.users.onUserChange(name => server.changed.push(name));
    server.token = (name) => {
        const user = server.users.getUserCache(name);
        return jwt.sign(server.authJwt.withSession({ id: name, groups: user.groups }, user.session), secret);
    };
    server.close = () => {
        server.users.stopUsersSync();
        server.storage.close();
    };
    return server;
}

module.exports = { startUsersServer };
