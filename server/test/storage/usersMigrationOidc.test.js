'use strict';

// The users moved from SQLite to the PostgreSQL users store keep their single sign-on link. Skipped without FUXA_TEST_PG.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const usrstorage = require('../../runtime/users/usrstorage');

const PG_URL = process.env.FUXA_TEST_PG;
const logger = { info() {}, warn() {}, error() {} };

(PG_URL ? describe : describe.skip)('Users moved from SQLite to PostgreSQL', () => {
    const schema = `users_move_${process.pid}`;
    let dir, pool;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxa-users-move-'));
        pool = new Pool({ connectionString: PG_URL });
    });

    afterEach(async () => {
        usrstorage.close();
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await pool.end();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    for (const oidc of [true, false]) {
        it(oidc ? 'keep the single sign-on link, the password and the session' : 'a SQLite store that never had single sign-on', async () => {
            await usrstorage.init({ workDir: dir, storage: { type: 'sqlite' }, oidc: { enabled: oidc } }, logger);
            if (oidc) {
                await usrstorage.createOidcUser({ username: 'eve', fullname: 'Eve', groups: 2, info: '{}', oidcSub: 'sub-eve' });
            }
            await usrstorage.setUser('bob', 'Bob', 'one', 2, '{}');
            const before = await usrstorage.getUsers();
            usrstorage.close();

            const url = new URL(PG_URL);
            await usrstorage.init({
                workDir: dir, oidc: { enabled: oidc }, storage: {
                    type: 'postgres', postgres: {
                        host: url.hostname, port: Number(url.port) || 5432, database: url.pathname.slice(1),
                        user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), schema
                    }
                }
            }, logger);
            const byName = (a, b) => a.username.localeCompare(b.username);
            assert.deepEqual((await usrstorage.getUsers()).sort(byName), before.sort(byName));
            assert.equal(await usrstorage.getOidcSub('bob'), null);
            if (oidc) {
                assert.equal((await usrstorage.getUserByOidcSub('sub-eve')).username, 'eve');
            }
        });
    }
});
