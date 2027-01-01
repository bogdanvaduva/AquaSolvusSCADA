'use strict';

/**
 * New groups and roles of a user apply on every server of a PostgreSQL users store
 * (docs/specs/032-user-changes-on-every-server): two servers, the second with the real live channel.
 * Skipped without FUXA_TEST_PG.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const { startUsersServer } = require('../helpers/users-server');
const { createLiveRuntime } = require('../helpers/live-runtime');

const PG_URL = process.env.FUXA_TEST_PG;
const SECRET = 'live-runtime-fixture';      // of the live-runtime harness
const ADMIN = -1, VIEWER = 4, OTHER = 2;    // VIEWER: group of the project permission

(PG_URL ? describe : describe.skip)('User changes apply on every server of the store (032)', () => {
    const schema = `users_sync_${process.pid}`;
    let dir, pool, one, two, fixture;

    const save = (server, username, groups, info = {}, more = {}) =>
        server.users.setUsers(Object.assign({ username, fullname: username, groups, info: JSON.stringify(info) }, more));
    const start = () => startUsersServer({ url: PG_URL, schema, dir, secret: SECRET });

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxa-users-sync-'));
        pool = new Pool({ connectionString: PG_URL });
        one = await start();
        await save(one, 'boss', ADMIN, {}, { password: 'x' });
        await save(one, 'ana', VIEWER, { roles: ['r1', 'r2'] }, { password: 'x' });
        await save(one, 'out', OTHER, {}, { password: 'x' });
        two = await start();
    });

    afterEach(async () => {
        if (fixture) {
            await fixture.close();
            fixture = null;
        }
        [one, two].forEach(server => server.close());
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await pool.end();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /** the second server with its sockets */
    async function live() {
        const { users, authJwt } = two;
        fixture = await createLiveRuntime({
            projects: { a: { id: 3, permission: { groups: VIEWER } } },
            users: {
                getUserCache: users.getUserCache, loadUser: users.loadUser, onUserChange: users.onUserChange,
                onSessionEnd: users.onSessionEnd, startUsersSync: users.startUsersSync
            },
            authJwt: { decode: authJwt.decode, setSessionSource: authJwt.setSessionSource, SESSION_ENDED: authJwt.SESSION_ENDED }
        });
    }

    async function isAdmin(client) {
        const before = fixture.called('devices.getSupportedProperty').length;
        client.emit('device-property', { endpoint: 'e', type: 't' });
        await fixture.settle(client);
        return fixture.called('devices.getSupportedProperty').length > before;
    }

    it('AC-1, AC-2, AC-4: open pages on the other server get the new rights within 5 seconds and stay signed in', async () => {
        await live();
        const boss = await fixture.attached(two.token('boss'));
        const out = await fixture.attached(two.token('out'));
        const ana = await fixture.attached(two.token('ana'));
        assert.equal(await isAdmin(boss), true);
        assert.equal(fixture.receivedOf(out, 'project-access')[0].granted, false);
        const at = Date.now();
        await save(one, 'boss', VIEWER);
        await save(one, 'out', VIEWER);
        await fixture.waitFor(out, 'project-access', m => m.granted === true, 5000);
        while (two.users.getUserCache('boss').groups !== VIEWER && Date.now() - at < 5000) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.ok(Date.now() - at < 5000);
        assert.equal(await isAdmin(boss), false);
        for (const client of [boss, out, ana]) {
            await fixture.settle(client);
            assert.deepEqual(fixture.receivedOf(client, 'session-ended'), []);
        }
        assert.equal(fixture.receivedOf(ana, 'project-access').length, 1);
        assert.deepEqual(two.ended, []);
        assert.equal(two.authJwt.decode(two.token('boss')).id, 'boss');
        assert.equal(two.infos.filter(m => /rights of user '(boss|out)' updated/.test(m)).length, 2);
    });

    it('AC-3: a deleted role is taken away from its users', async () => {
        await one.users.setRoles([{ id: 'r1', name: 'r1' }, { id: 'r2', name: 'r2' }]);
        await one.users.removeRoles([{ id: 'r1' }]);
        assert.equal(await two.users.syncUsers(), 1);
        assert.deepEqual(two.users.getUserCache('ana').info.roles, ['r2']);
        assert.deepEqual(two.changed, ['ana']);
        assert.equal(await two.users.syncUsers(), 0);
    });

    it('AC-5: nothing changed, or only the name and the start view: nobody is read again', async () => {
        assert.equal(await two.users.syncUsers(), 0);
        await save(one, 'ana', VIEWER, { roles: ['r1', 'r2'], start: 'v1' }, { fullname: 'Ana' });
        assert.equal(await two.users.syncUsers(), 0);
        assert.equal(await one.users.syncUsers(), 0);
        assert.deepEqual(two.changed, []);
        assert.deepEqual(two.infos.filter(m => /rights of user/.test(m)), []);
    });

    it('FR-3: the groups set by single sign-on', async () => {
        await one.users.createOidcUser({ username: 'sso', fullname: 'S', groups: ADMIN, info: '{}', oidcSub: 's1' });
        await two.users.loadUser('sso');
        await one.users.setOidcUserPermissions('sso', 's1', OTHER, '{}');
        assert.equal(await two.users.syncUsers(), 1);
        assert.equal(two.users.getUserCache('sso').groups, OTHER);
        assert.deepEqual(two.ended, []);
    });

    it('a user without groups (role mode) and one with an unreadable info are not read again and again', async () => {
        await save(one, 'role', null, { roles: ['r1'] }, { password: 'x' });
        await two.users.loadUser('role');
        await pool.query(`UPDATE ${schema}.users SET info = '{broken' WHERE username = 'ana'`);
        assert.equal(await two.users.syncUsers(), 1);       // its roles are gone
        assert.equal(await two.users.syncUsers(), 0);
        assert.equal(await one.users.syncUsers(), 1);
        assert.equal(await one.users.syncUsers(), 0);
    });

    it('AC-6: a server that could not read the store applies the change when it can', async () => {
        await pool.query(`ALTER TABLE ${schema}.users RENAME TO hidden`);
        assert.equal(await two.users.syncUsers(), 0);
        await pool.query(`UPDATE ${schema}.hidden SET groups = ${OTHER} WHERE username = 'boss'`);
        assert.equal(two.users.getUserCache('boss').groups, ADMIN);
        await pool.query(`ALTER TABLE ${schema}.hidden RENAME TO users`);
        assert.equal(await two.users.syncUsers(), 1);
        assert.equal(two.users.getUserCache('boss').groups, OTHER);
    });
});
