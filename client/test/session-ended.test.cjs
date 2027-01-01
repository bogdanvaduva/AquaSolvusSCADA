const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
const rxjs = require('rxjs');
const operators = require('rxjs/operators');

// docs/specs/031-sessions-end-on-password-change TASK-005: the actual AuthService, UserService and AuthInterceptor,
// with controlled Angular services and HTTP.
function load(file, imports, globals = {}) {
    const filename = path.join(__dirname, '../src/app', file);
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true }
    });
    const exports = {};
    vm.runInNewContext(result.outputText, { exports, console: { error() {} }, ...globals, require: name => imports[name] || {} }, { filename });
    return exports;
}

class HttpHeaders { constructor(values) { this.values = values; } }
class HttpErrorResponse { constructor(status) { this.status = status; } }
const common = {
    '@angular/core': { Injectable: () => () => {} },
    '@angular/common/http': { HttpHeaders, HttpErrorResponse, HTTP_INTERCEPTORS: 'x' },
    rxjs, 'rxjs/operators': operators,
    '../../environments/environment': { environment: { serverEnabled: true } },
    '../_helpers/endpointapi': { EndPointApi: { getURL: () => '' } }
};

function setup(user = { username: 'admin', groups: -1, token: 't1' }) {
    const env = { reloads: 0, posts: [], tokens: [] };
    const storage = new Map(user ? [['currentUser', JSON.stringify(user)]] : []);
    const http = { post: (url, body) => { const reply = new rxjs.Subject(); env.posts.push({ url, body, reply }); return reply; } };
    const settings = { getSettings: () => ({}), settings$: new rxjs.Subject(), loaded$: new rxjs.BehaviorSubject(true) };
    const payload = Buffer.from(JSON.stringify({ exp: 4e9 })).toString('base64');
    if (user?.token) {
        storage.set('currentUser', JSON.stringify({ ...user, token: user.token = `h.${payload}.${user.token}` }));
    }
    const { AuthService } = load('_services/auth.service.ts', {
        ...common, '../_models/user': { User: class {}, UserGroups: { ADMINMASK: [-1, 255] } }, '../_helpers/utils': { Utils: {} }
    }, {
        sessionStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
        window: { location: { reload: () => env.reloads++ } }, atob
    });
    env.auth = new AuthService(http, settings);
    env.auth.currentUser$.subscribe(u => env.tokens.push(u?.token));
    const { UserService } = load('_services/user.service.ts', common);
    env.users = new UserService(http, { get: () => rxjs.of('') }, { error() {} }, {}, env.auth, {}, {}, {});
    const { AuthInterceptor } = load('_helpers/auth-interceptor.ts', {
        ...common, '../_services/auth.service': { AuthService: 'auth' }, '../_services/project.service': { ProjectService: 'project' }
    });
    env.interceptor = new AuthInterceptor({ get: name => name === 'auth' ? env.auth : { reload() {} } });
    env.signOuts = () => env.posts.filter(p => p.url === '/api/signout').length;
    /** a request that the server refuses with 401 when reply is called */
    env.request = () => {
        const reply = new rxjs.Subject();
        const headers = { has: () => false, set: () => headers };
        const req = { headers, clone: () => req };
        env.interceptor.intercept(req, { handle: () => reply }).subscribe({ error() {} });
        return () => reply.error(new HttpErrorResponse(401));
    };
    return env;
}

test('an ended session signs out locally, without /api/signout', () => {
    const env = setup();
    env.auth.sessionEnded();
    assert.equal(env.auth.getUser(), null);
    assert.equal(env.reloads, 1);
    assert.equal(env.signOuts(), 0);
    env.auth.sessionEnded();
    assert.equal(env.reloads, 1);
});

test('a guest or nobody signed in: nothing to do', () => {
    for (const user of [null, { username: 'guest', groups: ['guest'], token: 'g' }]) {
        const env = setup(user);
        env.auth.sessionEnded();
        assert.equal(env.reloads, 0);
    }
});

test('the own password: session-ended and 401 during the request are ignored, the new token is taken', () => {
    const env = setup();
    const refused = env.request();
    env.users.setUser({ username: 'admin', password: 'new' }).subscribe();
    env.auth.sessionEnded();
    refused();
    const late = env.request();
    env.posts[0].reply.next({ token: 't2' });
    late();         // sent with the earlier token
    assert.equal(env.auth.getUserToken(), 't2');
    assert.equal(env.tokens.at(-1), 't2');
    assert.equal(env.reloads, 0);
    assert.equal(env.signOuts(), 0);
    env.request()();    // refused with the current token
    assert.equal(env.signOuts(), 1);
    env.auth.sessionEnded();
    assert.equal(env.reloads, 1);
});

test('the own password not saved: an ended session received meanwhile is applied', () => {
    const env = setup();
    env.users.setUser({ username: 'admin', password: 'new' }).subscribe({ error() {} });
    env.posts[0].reply.error(new HttpErrorResponse(400));
    assert.equal(env.reloads, 0);
    env.users.setUser({ username: 'admin', password: 'new' }).subscribe({ error() {} });
    env.auth.sessionEnded();
    env.posts[1].reply.error(new HttpErrorResponse(400));
    assert.equal(env.reloads, 1);
});

test('another user, or the own one without a password, is saved as before', () => {
    const env = setup();
    for (const user of [{ username: 'bob', password: 'x' }, { username: 'admin', password: '' }]) {
        env.users.setUser(user).subscribe();
        assert.equal(env.auth.isReplacedToken(env.auth.getUserToken()), false);
        env.posts.at(-1).reply.next(null);
    }
    env.auth.sessionEnded();
    assert.equal(env.reloads, 1);
});

test('every language has the hint of the user dialog', () => {
    const dir = path.join(__dirname, '../src/assets/i18n');
    for (const file of fs.readdirSync(dir)) {
        assert.ok(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))['dlg.userproperty-password-hint'], file);
    }
});
