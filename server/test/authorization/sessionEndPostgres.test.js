'use strict';

/**
 * Two servers on one PostgreSQL users store (docs/specs/031-sessions-end-on-password-change, FR-8): a password set on
 * one ends the sessions on the other. Skipped without FUXA_TEST_PG.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const PG_URL = process.env.FUXA_TEST_PG;
const SECRET = 'sessions-postgres';
const logger = { info() {}, warn() {}, error() {} };

(PG_URL ? describe : describe.skip)('A new password ends the sessions on every server of the store (031)', () => {
    const schema = `sessions_${process.pid}`;
    let dir, pool, servers;

    /** the modules of another server: loaded again, with their own cache and store connection */
    function loadServer() {
        const files = ['../../runtime/users', '../../runtime/users/usrstorage', '../../api/jwt-helper'].map(f => require.resolve(f));
        const saved = files.map(f => require.cache[f]);
        files.forEach(f => delete require.cache[f]);
        const [users, storage, authJwt] = files.map(f => require(f));
        files.forEach((f, i) => { saved[i] ? require.cache[f] = saved[i] : delete require.cache[f]; });
        return { users, storage, authJwt, ended: [], warnings: [] };
    }

    async function start() {
        const url = new URL(PG_URL);
        const postgres = {
            host: url.hostname, port: Number(url.port) || 5432, database: url.pathname.slice(1),
            user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), schema
        };
        const server = loadServer();
        const log = Object.assign({}, logger, { warn: m => server.warnings.push(m) });
        server.settings = { workDir: dir, secureEnabled: true, storage: { type: 'postgres', postgres } };
        await server.users.init(server.settings, log);
        server.authJwt.init(true, SECRET, 60);
        server.authJwt.setSessionSource({ get: server.users.getUserCache, load: server.users.loadUser });
        server.users.onSessionEnd(name => server.ended.push(name));
        server.token = (name) => jwt.sign(server.authJwt.withSession({ id: name }, server.users.getUserCache(name).session), SECRET);
        servers.push(server);
        return server;
    }

    const bob = (password, groups = 2) => ({ username: 'bob', fullname: 'Bob', password, groups, info: '{}' });

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxa-sessions-pg-'));
        pool = new Pool({ connectionString: PG_URL });
        servers = [];
    });

    afterEach(async () => {
        servers.forEach(server => { server.users.stopSessionSync(); server.storage.close(); });
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await pool.end();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('AC-9: the periodic reading ends the session on the other server within 5 seconds', async () => {
        const one = await start();
        await one.users.setUsers(bob('one'));
        const two = await start();
        two.users.startSessionSync();
        const old = two.token('bob');
        assert.equal(two.authJwt.decode(old).id, 'bob');
        const at = Date.now();
        await one.users.setUsers(bob('two'));
        while (!two.ended.length && Date.now() - at < 5000) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.deepEqual(two.ended, ['bob']);
        assert.throws(() => two.authJwt.decode(old), { code: 'session-ended' });
        await assert.rejects(two.authJwt.decodeCurrent(old), { code: 'session-ended' });
    });

    it('a session started on another server works before the reading, and ends the earlier ones here', async () => {
        const one = await start();
        await one.users.setUsers(bob('one'));
        const two = await start();
        await one.users.setUsers(bob('two', 4));
        const fresh = one.token('bob');
        assert.throws(() => two.authJwt.decode(fresh), { code: 'session-ended' });
        assert.equal((await two.authJwt.decodeCurrent(fresh)).id, 'bob');
        assert.deepEqual(two.ended, ['bob']);
        assert.equal(two.users.getUserCache('bob').groups, 4);
        // a user created after the start of this server
        await one.users.setUsers({ username: 'new', fullname: 'N', password: 'x', groups: 2, info: '{}' });
        assert.equal((await two.authJwt.decodeCurrent(one.token('new'))).id, 'new');
    });

    it('AC-8, AC-10: a removed user and a server that was off', async () => {
        const one = await start();
        await one.users.setUsers(bob('one'));
        const two = await start();
        const old = one.token('bob');
        await one.users.removeUsers('bob');
        assert.equal(await two.users.syncSessions(), 1);
        assert.deepEqual(two.ended, ['bob']);
        assert.equal(two.users.getUserCache('bob'), undefined);
        await one.users.setUsers(bob('one'));
        const three = await start();        // off until now
        assert.throws(() => three.authJwt.decode(old), { code: 'session-ended' });
        assert.equal(await three.users.syncSessions(), 0);
    });

    it('a user saved without password on a server that does not know it keeps its sessions', async () => {
        const one = await start();
        const two = await start();
        await one.users.setUsers(bob('one'));
        const token = one.token('bob');
        await two.users.setUsers(bob('', 4));
        assert.equal(two.authJwt.decode(token).id, 'bob');
        assert.equal(await one.users.syncSessions(), 0);
    });

    it('FR-10: the table of an older version gets the column and its tokens stay valid', async () => {
        await pool.query(`CREATE SCHEMA ${schema}`);
        await pool.query(`CREATE TABLE ${schema}.users (username TEXT PRIMARY KEY, fullname TEXT, password TEXT, groups INTEGER, info TEXT, oidc_sub TEXT)`);
        await pool.query(`INSERT INTO ${schema}.users VALUES ('eve', 'Eve', 'x', 2, '{}')`);
        const one = await start();
        const legacy = jwt.sign({ id: 'eve' }, SECRET);
        assert.equal(one.authJwt.decode(legacy).id, 'eve');
        await one.users.setUsers({ username: 'eve', fullname: 'Eve', password: 'y', groups: 2, info: '{}' });
        assert.throws(() => one.authJwt.decode(legacy), { code: 'session-ended' });
        await start();
    });

    it('a store that cannot be read is logged once and keeps the sessions', async () => {
        const one = await start();
        await one.users.setUsers(bob('one'));
        await pool.query(`ALTER TABLE ${schema}.users RENAME TO hidden`);
        await one.users.syncSessions();
        await one.users.syncSessions();
        assert.equal(one.warnings.filter(m => /password changes/.test(m)).length, 1);
        assert.equal(one.authJwt.decode(one.token('bob')).id, 'bob');
        await pool.query(`ALTER TABLE ${schema}.hidden RENAME TO users`);
        assert.equal(await one.users.syncSessions(), 0);
        assert.deepEqual(one.ended, []);
    });
});
