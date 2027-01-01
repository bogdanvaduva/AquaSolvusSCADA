'use strict';

/**
 * A new password ends the sessions of the user (docs/specs/031-sessions-end-on-password-change):
 * the real users store (SQLite), token checks, sign-in and users API, live channel and Node-RED gate.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const sqlite3 = require('sqlite3');

const authJwt = require('../../api/jwt-helper');
const authApi = require('../../api/auth');
const usersApi = require('../../api/users');
const verifyApiOrToken = require('../../api/apikeys/verify-api-or-token');
const users = require('../../runtime/users');
const usrstorage = require('../../runtime/users/usrstorage');
const { installNodeRedWebSocketAuth } = require('../../integrations/node-red');
const { createLiveRuntime } = require('../helpers/live-runtime');

const SECRET = 'live-runtime-fixture';      // of the live-runtime harness
const logger = { info() {}, warn() {}, error() {} };

describe('A new password ends the sessions of the user (031)', () => {
    let dir, settings, server, base, ended, changed, failures;

    const open = async (workDir) => {
        settings = { workDir, secureEnabled: true, storage: { type: 'sqlite' } };
        await users.init(settings, logger);
    };

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxa-sessions-'));
        await open(dir);
        authJwt._resetUsersStore();
        authJwt.init(true, SECRET, 60);
        authJwt.setSessionSource({ get: users.getUserCache, load: users.loadUser });
        ended = [];
        changed = [];
        failures = [];
        await users.setUsers({ username: 'bob', fullname: 'Bob', password: 'one', groups: 2, info: '{}' });
        await users.setUsers({ username: 'ana', fullname: 'Ana', password: 'one', groups: 2, info: '{}' });
    });

    afterEach(async () => {
        if (server) {
            await new Promise(resolve => server.close(resolve));
            server = null;
        }
        authJwt._resetUsersStore();
        usrstorage.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    // the listeners can't be removed: they write in the arrays of the running test
    before(() => {
        users.onSessionEnd(name => ended && ended.push(name));
        users.onUserChange(name => changed && changed.push(name));
    });

    async function startApi(refreshCookie = true) {
        const runtime = {
            project: {}, settings, users, logger: { info() {}, warn() {}, error: (m) => failures.push(m) },
            events: { emit() {} }, apiKeys: { getApiKeys: async () => [{ id: 'bob', key: 'k1', enabled: true }] }
        };
        authApi.init(runtime, SECRET, 60, refreshCookie, '7d');
        const secure = verifyApiOrToken(runtime);
        usersApi.init(runtime, secure, req => req.userGroups);
        const app = express();
        app.use(express.json());
        app.use(authApi.app());
        app.use(usersApi.app());
        app.get('/who', secure, (req, res) => res.json({ id: req.userId, authenticated: !!req.isAuthenticated }));
        app.get('/renew', secure, (req, res) => res.json({ token: authJwt.getNewTokenFromRequest(req) }));
        server = http.createServer(app);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
    }

    const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];

    async function signIn(username, password) {
        const res = await fetch(`${base}/api/signin`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password })
        });
        assert.equal(res.status, 200);
        return { token: (await res.json()).data.token, cookie: cookieOf(res) };
    }

    const who = async (token) => (await fetch(`${base}/who`, { headers: { 'x-access-token': token } })).json();
    const refresh = (cookie) => fetch(`${base}/api/refresh`, { method: 'POST', headers: { cookie } });
    const save = (token, params, headers) => fetch(`${base}/api/users`, {
        method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, token ? { 'x-access-token': token } : {}, headers),
        body: JSON.stringify({ params })
    });

    describe('users store', () => {
        it('a password changes the session mark, the other fields do not', async () => {
            const mark = users.getUserCache('bob').session;
            assert.ok(mark);
            await users.setUsers({ username: 'bob', fullname: 'Robert', password: '', groups: 4, info: '{"roles":["r"]}' });
            assert.equal(users.getUserCache('bob').session, mark);
            assert.deepEqual(ended, []);
            assert.deepEqual(changed.filter(n => n === 'bob').length, 2);   // created, groups
            await users.setUsers({ username: 'bob', fullname: 'Robert', password: 'two', groups: 4, info: '{"roles":["r"]}' });
            assert.notEqual(users.getUserCache('bob').session, mark);
            assert.deepEqual(ended, ['bob']);
            assert.equal((await users.getUsers({ username: 'bob' }))[0].session, users.getUserCache('bob').session);
        });

        it('a role removed from the users keeps the sessions', async () => {
            await users.setRoles([{ id: 'r', name: 'r' }]);
            await users.setUsers({ username: 'bob', fullname: 'Bob', groups: 2, info: '{"roles":["r"]}' });
            const mark = users.getUserCache('bob').session;
            await users.removeRoles([{ id: 'r' }]);
            assert.deepEqual(users.getUserCache('bob'), { info: { roles: [] }, groups: 2, session: mark });
            assert.deepEqual(ended, []);
        });

        it('the mark of a user removed and created again is another one', async () => {
            const mark = users.getUserCache('bob').session;
            await users.removeUsers('bob');
            assert.deepEqual(ended, ['bob']);
            await users.setUsers({ username: 'bob', fullname: 'Bob', groups: 2, info: '{}' });
            assert.ok(users.getUserCache('bob').session);
            assert.notEqual(users.getUserCache('bob').session, mark);
        });

        it('a store of the previous version: the tokens stay valid until a password is set, also after a restart', async () => {
            usrstorage.close();
            const old = fs.mkdtempSync(path.join(dir, 'old-'));
            const db = new sqlite3.Database(path.join(old, 'users.fuxap.db'));
            await new Promise((resolve, reject) => db.exec(
                'CREATE TABLE users (username TEXT PRIMARY KEY, fullname TEXT, password TEXT, groups INTEGER, info TEXT);' +
                'CREATE TABLE roles (name TEXT PRIMARY KEY, value TEXT);' +
                "INSERT INTO users VALUES ('eve', 'Eve', 'x', 2, '{}');", err => err ? reject(err) : resolve()));
            await new Promise(resolve => db.close(resolve));
            await open(old);
            const legacy = jwt.sign({ id: 'eve', groups: 2 }, SECRET);
            assert.equal(authJwt.decode(legacy).id, 'eve');
            await users.setUsers({ username: 'eve', fullname: 'Eve', password: 'new', groups: 2, info: '{}' });
            assert.throws(() => authJwt.decode(legacy), { code: 'session-ended' });
            usrstorage.close();
            await open(old);
            assert.throws(() => authJwt.decode(legacy), { code: 'session-ended' });
            await assert.rejects(authJwt.decodeCurrent(legacy), { code: 'session-ended' });
        });
    });

    describe('tokens and REST', () => {
        it('AC-1, AC-2, AC-4, AC-7: the old sessions are guests and cannot be renewed, a new one works at once', async () => {
            await startApi();
            const first = await signIn('bob', 'one');
            const second = await signIn('bob', 'one');
            const ana = await signIn('ana', 'one');
            const admin = await signIn('admin', '123456');
            assert.deepEqual(await who(first.token), { id: 'bob', authenticated: true });
            assert.equal((await refresh(second.cookie)).status, 200);

            const res = await save(admin.token, { username: 'bob', fullname: 'Bob', password: 'two', groups: 2, info: '{}' });
            assert.equal(res.status, 200);
            assert.equal(await res.text(), '');         // only the own password answers a token
            const again = await signIn('bob', 'two');

            for (const old of [first, second]) {
                assert.deepEqual(await who(old.token), { id: 'guest', authenticated: false });
                const renewed = await (await fetch(`${base}/renew`, { headers: { 'x-access-token': old.token } })).json();
                assert.equal(renewed.token, null);
                const cookie = await refresh(old.cookie);
                assert.equal(cookie.status, 401);
                assert.match(cookie.headers.get('set-cookie'), /^fuxa_refresh=;/);
            }
            assert.deepEqual(await who(again.token), { id: 'bob', authenticated: true });
            assert.equal((await refresh(again.cookie)).status, 200);
            const renewed = await (await fetch(`${base}/renew`, { headers: { 'x-access-token': again.token } })).json();
            assert.deepEqual(await who(renewed.token), { id: 'bob', authenticated: true });
            assert.deepEqual(await who(ana.token), { id: 'ana', authenticated: true });
            assert.equal((await refresh(ana.cookie)).status, 200);
        });

        it('AC-5: the administrator who sets the own password goes on, its other sessions end', async () => {
            await startApi();
            const a = await signIn('admin', '123456');
            const b = await signIn('admin', '123456');
            const res = await save(a.token, { username: 'admin', fullname: 'A', password: 'new', groups: -1, info: '{}' });
            const { token } = await res.json();
            assert.deepEqual(await who(token), { id: 'admin', authenticated: true });
            assert.equal((await refresh(cookieOf(res))).status, 200);
            assert.equal((await who(b.token)).id, 'guest');
            assert.equal((await who(a.token)).id, 'guest');
            assert.equal((await refresh(b.cookie)).status, 401);
        });

        it('the own password without refresh cookies sets none; an API key named as the user gets no session', async () => {
            await startApi(false);
            const a = await signIn('admin', '123456');
            const res = await save(a.token, { username: 'admin', fullname: 'A', password: 'new', groups: -1, info: '{}' });
            assert.ok((await res.json()).token);
            assert.equal(res.headers.get('set-cookie'), null);
            const byKey = await save(null, { username: 'bob', fullname: 'B', password: 'x', groups: 2, info: '{}' }, { 'x-api-key': 'k1' });
            assert.equal(byKey.status, 200);
            assert.equal(await byKey.text(), '');
        });

        it('AC-6, AC-8: groups and name keep the session; a removed user, also created again, does not', async () => {
            await startApi();
            const bob = await signIn('bob', 'one');
            const admin = await signIn('admin', '123456');
            await save(admin.token, { username: 'bob', fullname: 'Robert', password: '', groups: 4, info: '{}' });
            assert.equal((await who(bob.token)).id, 'bob');
            await users.removeUsers('bob');
            assert.equal((await who(bob.token)).id, 'guest');
            await users.setUsers({ username: 'bob', fullname: 'Bob', password: 'one', groups: 2, info: '{}' });
            assert.equal((await who(bob.token)).id, 'guest');
            assert.equal((await refresh(bob.cookie)).status, 401);
        });

        it('the users list has neither passwords nor session marks', async () => {
            await startApi();
            const admin = await signIn('admin', '123456');
            const list = await (await fetch(`${base}/api/users`, { headers: { 'x-access-token': admin.token } })).json();
            assert.equal(list.length, 3);
            list.forEach(user => assert.deepEqual(Object.keys(user).sort(), ['fullname', 'groups', 'info', 'username']));
        });

        it('refuses when the store cannot be read, and never checks the guest token', async () => {
            authJwt.setSessionSource({ get: () => undefined, load: async () => { throw new Error('store down'); } });
            await assert.rejects(authJwt.decodeCurrent(jwt.sign({ id: 'bob' }, SECRET)), /store down/);
            await startApi();
            assert.equal((await who(jwt.sign({ id: 'bob', groups: -1 }, SECRET))).id, 'guest');
            assert.equal(authJwt.decode(authJwt.getGuestToken()).id, 'guest');
        });
    });

    describe('live connections', () => {
        let fixture;
        const tokenOf = (name) => jwt.sign(authJwt.withSession({ id: name, groups: 2 }, users.getUserCache(name).session), SECRET);

        beforeEach(async () => {
            fixture = await createLiveRuntime({
                projects: { a: { id: 3, permission: { groups: 2 } } },
                users: { getUserCache: users.getUserCache, loadUser: users.loadUser, onUserChange: users.onUserChange, onSessionEnd: users.onSessionEnd },
                authJwt: { decode: authJwt.decode, setSessionSource: authJwt.setSessionSource, SESSION_ENDED: authJwt.SESSION_ENDED }
            });
        });

        afterEach(() => fixture.close());

        async function writes(client) {
            const before = fixture.called('devices.setDeviceValue').length;
            client.emit('device-values', { cmd: 'set', var: { id: 't1', source: 'd1', value: 1 } });
            await fixture.settle(client);
            return fixture.called('devices.setDeviceValue').length > before;
        }

        it('FR-3, AC-7: the open sockets of the user are told and become guests, the others go on', async () => {
            const bob = await fixture.attached(tokenOf('bob'));
            const bob2 = await fixture.attached(tokenOf('bob'));
            const ana = await fixture.attached(tokenOf('ana'));
            assert.equal(await writes(bob), true);
            await users.setUsers({ username: 'bob', fullname: 'Bob', password: 'two', groups: 2, info: '{}' });
            for (const client of [bob, bob2]) {
                await fixture.waitFor(client, 'session-ended');
                await fixture.waitFor(client, 'project-access', m => m.granted === false);
                assert.equal(await writes(client), false);
            }
            await fixture.settle(ana);
            assert.deepEqual(fixture.receivedOf(ana, 'session-ended'), []);
            assert.equal(fixture.receivedOf(ana, 'project-access').length, 1);
            assert.equal(await writes(ana), true);
        });

        it('a page that connects again with the ended session is told, with the new one it is the user', async () => {
            const old = tokenOf('bob');
            await users.setUsers({ username: 'bob', fullname: 'Bob', password: 'two', groups: 2, info: '{}' });
            const client = await fixture.attached(old);
            assert.equal(fixture.receivedOf(client, 'session-ended').length, 1);
            assert.equal(fixture.receivedOf(client, 'project-access')[0].granted, false);
            const next = await fixture.attached(tokenOf('bob'));
            assert.deepEqual(fixture.receivedOf(next, 'session-ended'), []);
            assert.equal(await writes(next), true);
            assert.deepEqual(fixture.env.errors, []);
        });

        it('a removed user is told, new groups are not an end', async () => {
            const bob = await fixture.attached(tokenOf('bob'));
            await users.setUsers({ username: 'bob', fullname: 'Bob', password: '', groups: 3, info: '{}' });
            await fixture.settle(bob);
            assert.deepEqual(fixture.receivedOf(bob, 'session-ended'), []);
            await users.removeUsers('bob');
            await fixture.waitFor(bob, 'session-ended');
            assert.equal(await writes(bob), false);
        });
    });

    it('AC-3: the Node-RED WebSocket of an ended administrator session closes and is not accepted again', async () => {
        server = http.createServer();
        const sockets = [];
        server.on('connection', socket => sockets.push(socket));
        installNodeRedWebSocketAuth(server, { settings, runtime: { users }, authJwt });
        server.on('upgrade', (req, socket) => {
            if (!socket.destroyed) {
                socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
            }
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        await users.setUsers({ username: 'root', fullname: 'R', password: 'one', groups: -1, info: '{}' });
        const tokenOf = (name) => jwt.sign(authJwt.withSession({ id: name, groups: -1 }, users.getUserCache(name).session), SECRET);
        const connect = (token) => new Promise((resolve, reject) => {
            const req = http.request({
                port: server.address().port, host: '127.0.0.1', path: '/nodered/comms', agent: false,
                headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'x-access-token': token }
            });
            req.on('upgrade', (res, socket) => { socket.on('error', () => {}); resolve(socket); });
            req.on('response', res => { res.resume(); resolve(res.statusCode); });
            req.on('error', reject);
            req.end();
        });
        const old = tokenOf('root');
        const root = await connect(old);
        const admin = await connect(tokenOf('admin'));
        const closed = new Promise(resolve => root.on('close', resolve));
        root.resume();
        await users.setUsers({ username: 'root', fullname: 'R', password: 'two', groups: -1, info: '{}' });
        await closed;
        assert.equal(admin.destroyed, false);
        assert.equal(await connect(old), 401);
        const next = await connect(tokenOf('root'));
        assert.notEqual(next, 401);
        // no longer administrator: closed too (spec 032)
        const demoted = new Promise(resolve => next.on('close', resolve));
        next.resume();
        await users.setUsers({ username: 'root', fullname: 'R', password: '', groups: 2, info: '{}' });
        await demoted;
        assert.equal(admin.destroyed, false);
        admin.destroy();
        sockets.forEach(socket => socket.destroy());
    });
});
