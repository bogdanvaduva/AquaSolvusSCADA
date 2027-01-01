const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
const rxjs = require('rxjs');
const operators = require('rxjs/operators');

// A page reloaded with the refresh-cookie sign-in: the requests and the route guard wait until the cookie gave the
// user, else the project is loaded as for a guest. The actual AuthService, AuthInterceptor and AuthGuard.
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

function setup(stored) {
    const env = { dialogs: 0, sent: [] };
    const common = {
        '@angular/core': { Injectable: () => () => {} },
        '@angular/common/http': { HttpHeaders: class {}, HttpErrorResponse: class {}, HTTP_INTERCEPTORS: 'x' },
        rxjs, 'rxjs/operators': operators,
        '../../environments/environment': { environment: { serverEnabled: true } },
        '../_helpers/endpointapi': { EndPointApi: { getURL: () => '' } }
    };
    env.refresh = new rxjs.Subject();
    env.settings = { value: {}, getSettings: () => env.settings.value, settings$: new rxjs.Subject(), loaded$: new rxjs.BehaviorSubject(false) };
    const { AuthService } = load('_services/auth.service.ts', {
        ...common, '../_models/user': { User: class {}, UserGroups: { ADMINMASK: [-1, 255] } }, '../_helpers/utils': { Utils: {} }
    }, {
        sessionStorage: { getItem: () => stored ? JSON.stringify(stored) : null, setItem() {}, removeItem() {} },
        window: { location: { reload() {} } }, atob
    });
    env.auth = new AuthService({ post: () => env.refresh }, env.settings);
    const { AuthInterceptor } = load('_helpers/auth-interceptor.ts', {
        ...common, '../_services/auth.service': { AuthService: 'auth' }, '../_services/project.service': { ProjectService: 'project' }
    });
    const interceptor = new AuthInterceptor({ get: () => env.auth });
    env.request = (url) => {
        const make = (token) => ({ url, token, headers: { has: () => false, set: (k, v) => (k === 'x-access-token' ? { token: v } : {}) }, clone: (o) => make(o.headers.token ?? token) });
        interceptor.intercept(make(null), { handle: req => { env.sent.push([req.url, req.token]); return rxjs.of({}); } }).subscribe();
    };
    const { AuthGuard } = load('auth.guard.ts', { ...common, './login/login.component': {} });
    const guard = new AuthGuard(env.auth, {}, {}, { isSecurityEnabled: () => true, checkServer: () => rxjs.of({ secureEnabled: true }) },
        { open: () => { env.dialogs++; return { afterClosed: () => new rxjs.Subject() }; } }, {});
    env.guard = () => { env.allowed = undefined; guard.canActivate().subscribe(v => { env.allowed = v; }); };
    env.settle = (cookie) => {
        env.settings.value = { enableRefreshCookieAuth: cookie };
        env.settings.settings$.next(env.settings.value);
        env.settings.loaded$.next(true);
    };
    return env;
}

test('with the refresh cookie the project and the guard wait for the user', () => {
    const env = setup({ username: 'admin', groups: -1 });
    env.request('/api/settings');
    env.request('./assets/i18n/en.json');
    env.request('/api/project?views=lazy');
    env.guard();
    assert.deepEqual(env.sent, [['/api/settings', null], ['./assets/i18n/en.json', null]]);
    env.settle(true);
    assert.equal(env.sent.length, 2);
    env.refresh.next({ data: { username: 'admin', groups: -1, token: 't1' } });
    assert.deepEqual(env.sent[2], ['/api/project?views=lazy', 't1']);
    assert.equal(env.allowed, true);
    assert.equal(env.dialogs, 0);
});

test('a refused cookie: the requests go as guest and the guard asks to sign in', () => {
    const env = setup(null);
    env.request('/api/project');
    env.guard();
    env.settle(true);
    env.refresh.error({ status: 401 });
    assert.deepEqual(env.sent, [['/api/project', null]]);
    assert.equal(env.dialogs, 1);
});

test('without the refresh cookie only the settings are awaited, with a token nothing', () => {
    const guest = setup(null);
    guest.request('/api/project');
    assert.equal(guest.sent.length, 0);
    guest.settle(false);
    assert.equal(guest.sent.length, 1);
    const payload = Buffer.from(JSON.stringify({ exp: 4e9 })).toString('base64');
    const user = setup({ username: 'admin', groups: -1, token: `h.${payload}.s` });
    user.request('/api/project');
    user.guard();
    assert.deepEqual(user.sent, [['/api/project', `h.${payload}.s`]]);
    assert.equal(user.allowed, true);
});

test('no answer at all: the requests go after 10 seconds', t => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
    const env = setup(null);
    env.request('/api/project');
    t.mock.timers.tick(9000);
    assert.equal(env.sent.length, 0);
    t.mock.timers.tick(2000);
    assert.equal(env.sent.length, 1);
});
