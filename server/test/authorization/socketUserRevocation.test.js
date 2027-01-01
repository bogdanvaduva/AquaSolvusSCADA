'use strict';

/**
 * The Socket.IO permission follows the current user, not the groups of its token (upstream GHSA-jv39-q4rr-596x,
 * GHSA-v489-xwwf-87q3), and the console of the server scripts goes to the admin sockets only (GHSA-7w69-58ph-rj7m).
 * Through the real runtime and live channel.
 */

const assert = require('node:assert/strict');
const { createLiveRuntime, token } = require('../helpers/live-runtime');

const ADMIN = -1;
const VIEWER = 4;       // group of the project permission
const OTHER = 2;        // no access to the project

describe('Socket.IO permission follows the current user', () => {
    let fixture;
    let users;          // users cache of this server
    let store;          // users of the store
    let changed;        // users.onUserChange listener
    let runtimeEvents;

    async function start(settings = {}) {
        users = new Map([['boss', { groups: ADMIN, info: {} }], ['viewer', { groups: VIEWER, info: {} }]]);
        store = new Map();
        fixture = await createLiveRuntime({
            settings,
            users: {
                getUserCache: (name) => users.get(name),
                onUserChange: (fn) => { changed = fn; },
                loadUser: async (name) => {
                    await new Promise(resolve => setTimeout(resolve, 30));
                    if (store.has(name)) users.set(name, store.get(name));
                    return users.get(name);
                }
            }
        });
        runtimeEvents = fixture.runtime.events;
    }

    afterEach(async () => {
        await fixture.close();
    });

    function setUser(name, user) {
        user ? users.set(name, user) : users.delete(name);
        changed(name);
    }

    /** an admin only request reaches the devices */
    async function isAdmin(client) {
        const before = fixture.called('devices.getSupportedProperty').length;
        client.emit('device-property', { endpoint: 'e', type: 't' });
        await fixture.settle(client);
        return fixture.called('devices.getSupportedProperty').length > before;
    }

    async function writes(client) {
        const before = fixture.called('devices.setDeviceValue').length;
        client.emit('device-values', { cmd: 'set', var: { id: 't1', source: 'd1', value: 1 } });
        await fixture.settle(client);
        return fixture.called('devices.setDeviceValue').length > before;
    }

    it('keeps the rights of an unchanged administrator', async () => {
        await start();
        const client = await fixture.attached(token('boss', ADMIN));
        assert.equal(await isAdmin(client), true);
        assert.equal(await writes(client), true);
    });

    it('a demoted administrator loses the admin requests on the open socket and with the old token', async () => {
        await start();
        const old = token('boss', ADMIN);
        const client = await fixture.attached(old);
        assert.equal(await isAdmin(client), true);
        setUser('boss', { groups: VIEWER, info: {} });
        await fixture.settle(client);
        assert.equal(await isAdmin(client), false);
        assert.equal(await writes(client), true);
        const again = await fixture.attached(old);
        assert.equal(await isAdmin(again), false);
    });

    it('a removed user becomes guest on the open socket and with the old token', async () => {
        await start();
        const old = token('boss', ADMIN);
        const client = await fixture.attached(old);
        setUser('boss', null);
        await fixture.settle(client);
        assert.equal(await isAdmin(client), false);
        assert.equal(await writes(client), false);
        const again = await fixture.attached(old);
        assert.equal(await isAdmin(again), false);
        assert.equal(await writes(again), false);
    });

    it('checks the access to the project again and leaves the other users alone', async () => {
        await start();
        const client = await fixture.attached(token('viewer', VIEWER));
        const boss = await fixture.attached(token('boss', ADMIN));
        assert.equal(fixture.receivedOf(client, 'project-access').at(-1).granted, true);
        setUser('viewer', { groups: OTHER, info: {} });
        await fixture.waitFor(client, 'project-access', message => message.granted === false);
        await fixture.settle(boss);
        assert.equal(fixture.receivedOf(boss, 'project-access').length, 1);
        assert.equal(await isAdmin(boss), true);
    });

    it('a user created by another server of the store is read from the store before the attach', async () => {
        await start();
        store.set('remote', { groups: ADMIN, info: {} });
        const client = await fixture.attached(token('remote', 0));
        assert.equal(fixture.receivedOf(client, 'project-access')[0].granted, true);
        assert.equal(await isAdmin(client), true);
        assert.deepEqual(fixture.env.errors, []);
    });

    it('in role mode a legacy groups value is not admin', async () => {
        await start({ userRole: true });
        users.set('legacy', { groups: 255, info: { roles: [] } });
        users.set('admin', { groups: ADMIN, info: {} });
        assert.equal(await isAdmin(await fixture.session(token('legacy', 255))), false);
        assert.equal(await isAdmin(await fixture.attached(token('admin', ADMIN))), true);
    });

    it('sends the script console to the admin sockets only, the script commands to everyone', async () => {
        await start({ secureOnlyEditor: true });
        const boss = await fixture.attached(token('boss', ADMIN));
        const viewer = await fixture.attached(token('viewer', VIEWER));
        const guest = await fixture.attached();
        runtimeEvents.emit('script-console', { msg: 'canary', type: 'log' });
        fixture.runtime.scriptSendCommand({ command: 'SETVIEW', params: ['v'] });
        await fixture.settle(boss, viewer, guest);
        assert.deepEqual(fixture.receivedOf(boss, 'script-console'), [{ msg: 'canary', type: 'log' }]);
        for (const client of [viewer, guest]) {
            assert.deepEqual(fixture.receivedOf(client, 'script-console'), []);
            assert.equal(fixture.receivedOf(client, 'script-command').length, 1);
        }
    });

    it('sends the script console to every socket when the security is off', async () => {
        await start({ secureEnabled: false });
        const guest = await fixture.attached();
        runtimeEvents.emit('script-console', { msg: 'open', type: 'log' });
        await fixture.settle(guest);
        assert.equal(fixture.receivedOf(guest, 'script-console').length, 1);
    });
});

describe('Users cache: change listeners and load of a single user', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const users = require('../../runtime/users');
    let dir;

    before(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'users-change-'));
        await users.init({ workDir: dir }, { info() {}, warn() {}, error() {} });
    });

    after(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('init resolves with the users already in the cache', () => {
        assert.ok(users.getUserCache('admin'));
    });

    it('tells a change of groups or roles and a removal, not the other changes', async () => {
        const names = [];
        users.onUserChange(name => names.push(name));
        const info = (roles, start) => JSON.stringify({ roles, start });
        await users.setUsers({ username: 'u1', fullname: 'U', password: 'p', groups: 1, info: info(['a'], 'v1') });
        await users.setUsers({ username: 'u1', fullname: 'U2', groups: 1, info: info(['a'], 'v2') });
        assert.deepEqual(names, ['u1']);
        await users.setUsers({ username: 'u1', fullname: 'U2', groups: 2, info: info(['a'], 'v2') });
        await users.setUsers({ username: 'u1', fullname: 'U2', groups: 2, info: info(['b'], 'v2') });
        await users.removeUsers('u1');
        assert.deepEqual(names, ['u1', 'u1', 'u1', 'u1']);
    });

    it('loadUser answers the user of the store, undefined when it does not exist', async () => {
        assert.equal((await users.loadUser('admin')).groups, users.getUserCache('admin').groups);
        assert.equal(await users.loadUser('nobody'), undefined);
        assert.equal(await users.loadUser(undefined), undefined);
    });
});
