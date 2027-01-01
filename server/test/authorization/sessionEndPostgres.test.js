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
const { startUsersServer } = require('../helpers/users-server');

const PG_URL = process.env.FUXA_TEST_PG;
const SECRET = 'sessions-postgres';

(PG_URL ? describe : describe.skip)('A new password ends the sessions on every server of the store (031)', () => {
    const schema = `sessions_${process.pid}`;
    let dir, pool, servers;

    async function start() {
        const server = await startUsersServer({ url: PG_URL, schema, dir, secret: SECRET });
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
        servers.forEach(server => { server.close(); });
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await pool.end();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('AC-9: the periodic reading ends the session on the other server within 5 seconds', async () => {
        const one = await start();
        await one.users.setUsers(bob('one'));
        const two = await start();
        two.users.startUsersSync();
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
        assert.equal(await two.users.syncUsers(), 1);
        assert.deepEqual(two.ended, ['bob']);
        assert.equal(two.users.getUserCache('bob'), undefined);
        await one.users.setUsers(bob('one'));
        const three = await start();        // off until now
        assert.throws(() => three.authJwt.decode(old), { code: 'session-ended' });
        assert.equal(await three.users.syncUsers(), 0);
    });

    it('a user saved without password on a server that does not know it keeps its sessions', async () => {
        const one = await start();
        const two = await start();
        await one.users.setUsers(bob('one'));
        const token = one.token('bob');
        await two.users.setUsers(bob('', 4));
        assert.equal(two.authJwt.decode(token).id, 'bob');
        assert.equal(await one.users.syncUsers(), 1);       // the new groups (spec 032)
        assert.deepEqual(one.ended, []);
        assert.equal(one.authJwt.decode(token).id, 'bob');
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
        await one.users.syncUsers();
        await one.users.syncUsers();
        assert.equal(one.warnings.filter(m => /user changes/.test(m)).length, 1);
        assert.equal(one.authJwt.decode(one.token('bob')).id, 'bob');
        await pool.query(`ALTER TABLE ${schema}.hidden RENAME TO users`);
        assert.equal(await one.users.syncUsers(), 0);
        assert.deepEqual(one.ended, []);
    });
});
