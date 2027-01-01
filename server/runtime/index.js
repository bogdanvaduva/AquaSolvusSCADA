
/**
 * 'runtime': the state of the running project and the managers that work on it. Wires them (init), starts and stops
 * the processing (start, stop, high availability, scaled mode) and applies the project changes (update, restart).
 * The rest is in modules that read the state through the runtime context (ctx below):
 *  sockets/              clients: users, requests, values and status sent to them
 *  plugins/store-sync    plugins recorded in the project store
 *  users/store-sync      users store in use and its security settings
 *  project/store-changes project changes of the other servers
 *  permissions           permission of a user on a project item
 */

var Promise = require('bluebird');
var Events = require('./events');
var events = Events.create();
var devices = require('./devices');
var project = require('./project');
var users = require('./users');
var apiKeys = require('./apikeys');
var alarms = require('./alarms');
var notificator = require('./notificator');
var scripts = require('./scripts');
var plugins = require('./plugins');
var localization = require('./localization');
const path = require('path');
const daqstorage = require('./storage/daqstorage');
const prjstorage = require('./project/prjstorage');
const externalChangeApply = require('./project/external-change');
const schedulerStorage = require('./scheduler/scheduler-storage');
const schedulerService = require('./scheduler/scheduler-service');
const recipeStorage = require('./recipes/recipe-storage');
const recipeService = require('./recipes/recipe-service');
var jobs = require('./jobs');
const gatewayHubModule = require('./gateway/hub');
const liveModule = require('./live');
const projectRuntimeModule = require('./project-runtime');
const projectRuntimeManager = require('./project-runtime/manager');
const presenceModule = require('./live/presence');
const haModule = require('./ha');
const scaleModule = require('./scale');
const pgLeaseModule = require('./ha/pg-lease');
const tagPermission = require('./devices/tag-permission');
const metrics = require('./metrics');
const valueDispatcherModule = require('./live/value-dispatcher');
const socketsModule = require('./sockets');
const pluginsSyncModule = require('./plugins/store-sync');
const usersSyncModule = require('./users/store-sync');
const storeChangesModule = require('./project/store-changes');
const permissionsModule = require('./permissions');
var valueDispatcher = null;

var api;
var settings
var logger;
var io;
var alarmsMgr;
var notificatorMgr;
var scriptsMgr;
var jobsMgr;
var gatewayHub = null;           // gateways (settings.role 'gateway') connected to this server
var live = liveModule.create();  // project rooms: the only path of live data to the clients
var projectRuntimes = null;      // projects running in addition to the open one (settings.runtimeProjects)
// the views the editors are editing, shared with the other servers of a PostgreSQL store (ADR-004)
var presence = presenceModule.create({
    live: live,
    logger: { warn: (message) => logger && logger.warn(message) },
    publish: (message) => (prjstorage.notifyPresence ? prjstorage.notifyPresence(message) : false)
});
var ha = null;                   // high availability: is this server the active one (lease)
var scale = null;                // scaled mode (docs/specs/021-horizontal-scaling): role, node, start checks
var processing = false;          // the open project is processed here (devices, alarms, scripts, ...)
var processingReady = null;
var schedulerInitPromise = Promise.resolve();
var socketPool = new Map();
var socketMutex = new Map();
var runtimeStarted = false;

/**
 * The runtime context given to the modules below: always the current value, most of the state is set by init.
 * They must read it at use (ctx.settings), never keep a copy.
 */
const ctx = {
    get settings() { return settings },
    get logger() { return logger },
    get api() { return api },
    get scale() { return scale },
    get valueDispatcher() { return valueDispatcher },
    get projectRuntimes() { return projectRuntimes },
    get gatewayHub() { return gatewayHub },
    get alarmsMgr() { return alarmsMgr },
    get notificatorMgr() { return notificatorMgr },
    get scriptsMgr() { return scriptsMgr },
    get jobsMgr() { return jobsMgr },
    get schedulerInitPromise() { return schedulerInitPromise },
    get runtimeStarted() { return runtimeStarted },
    get processing() { return processing },
    events: events,
    live: live,
    presence: presence,
    users: users,
    plugins: plugins,
    project: project,
    prjstorage: prjstorage,
    daqstorage: daqstorage,
    devices: devices,               // the local devices of the open project; for requests use devicesNow()
    tagPermission: tagPermission,
    schedulerService: schedulerService,
    recipeService: recipeService,
    externalChangeApply: externalChangeApply,
    cluster: cluster,
    devicesNow: devicesNow,
    alarmsNow: alarmsNow,
    restart: restart
};
const permissions = permissionsModule.create(ctx);
const sockets = socketsModule.create(ctx);
const pluginsSync = pluginsSyncModule.create(ctx);
const usersSync = usersSyncModule.create(ctx);
const storeChanges = storeChangesModule.create(ctx, pluginsSync, usersSync);

/**
 * Scaled mode (spec 021): the node of the open project while it runs, else null
 */
function cluster() {
    return (scale && scale.enabled && scale.cluster) || null;
}

/**
 * The open project's devices, alarms and scripts: the local managers, or in scaled mode the bus facades
 * (runtime/scale/node.js: the devices run on the workers, alarms and scripts on the project worker)
 */
function devicesNow() {
    const node = cluster();
    return node ? node.devices : devices;
}

function alarmsNow() {
    const node = cluster();
    return node ? node.alarmsMgr : alarmsMgr;
}

function scriptsNow() {
    const node = cluster();
    return node ? node.scriptsMgr : scriptsMgr;
}

function init(_io, _api, _settings, _log, eventsMain) {
    io = _io;
    settings = _settings;
    logger = _log;
    api = _api;
    localization.init({
        i18nPath: settings.httpStatic ? path.join(settings.httpStatic, 'assets', 'i18n') : undefined,
        logger
    });
    // check runtime init dependency and send to main if ready
    var checkInit = function () {
        if (!events.listenerCount('init-plugins-ok') && !events.listenerCount('init-users-ok') && !events.listenerCount('init-project-ok')) {
            eventsMain.emit('init-runtime-ok');
        }
    }
    events.once('init-plugins-ok', checkInit);
    events.once('init-users-ok', checkInit);
    events.once('init-project-ok', checkInit);

    daqstorage.init(settings, logger, runtime);

    // Initialize recipe services
    recipeStorage.init(settings, logger, runtime).then(() => {
        return recipeService.init(settings, logger, runtime);
    }).then(() => {
        logger.info('runtime init recipes successful!', true);
    }).catch(err => {
        logger.error('runtime.failed-to-init recipes: ' + err);
    });

    apiKeys.init(settings, logger).then(() => {
        logger.info('runtime init apiKeys successful!', true);
    }).catch(err => {
        logger.error('runtime.failed-to-init apiKeys: ' + err);
    });

    if (api && api.authJwt && typeof api.authJwt.setSessionSource === 'function') {
        // the tokens of a session ended by a new password are refused
        api.authJwt.setSessionSource({
            get: (username) => users.getUserCache(username),
            load: (username) => typeof users.loadUser === 'function' ? users.loadUser(username) : Promise.resolve()
        });
    }
    users.init(settings, logger).then(async result => {
        logger.info('runtime init users successful!', true);
        // the user changes of the other servers of a PostgreSQL users store
        if (typeof users.startUsersSync === 'function') {
            users.startUsersSync();
        }
        await usersSync.onStoreOpen();
        events.emit('init-users-ok');
    }).catch(function (err) {
        logger.error('runtime.failed-to-init users');
    });

    const projectInitPromise = project.init(settings, logger, runtime);
    projectInitPromise.then(result => {
        logger.info('runtime init project successful!', true);
        events.emit('init-project-ok');
        pluginsSync.init(true);
    }).catch(function (err) {
        logger.error('runtime.failed-to-init project');
        pluginsSync.init(false);
    });

    // scheduler services: the schedulers live in the project store (spec 021, ADR-009)
    schedulerInitPromise = Promise.resolve(projectInitPromise).catch(() => {}).then(() => {
        return schedulerStorage.init(settings, logger, runtime);
    }).then(() => {
        return schedulerService.init(settings, logger, runtime);
    }).then(() => {
        logger.info('runtime init scheduler services successful!', true);
    }).catch(err => {
        logger.error('runtime.failed-to-init scheduler services: ' + err);
    });
    alarmsMgr = alarms.create(runtime);
    notificatorMgr = notificator.create(runtime);
    scriptsMgr = scripts.create(runtime);
    jobsMgr = jobs.create(runtime);
    devices.init(runtime);

    // scaled mode: checks the store and Redis before anything is processed (spec 021 design §4.1);
    // when it is on, high availability is not used
    scale = scaleModule.create({ settings: settings, logger: logger });
    scale.onReady(() => {
        if (runtimeStarted) {
            return startProcessing().catch(err => logger.error(`runtime: start in scaled mode failed: ${err && err.message || err}`));
        }
    });

    // gateways: the devices with device.gateway are read by that gateway, which pushes the values here.
    // In scaled mode they connect to the front servers only (a worker has no gateway hub, spec 021 §5.5)
    if (io && io.httpServer && !(scale.enabled && !scale.isFront())) {
        gatewayHub = gatewayHubModule.create();
        gatewayHub.init(runtime, {
            server: io.httpServer, basePath: settings.basePath || '',
            // high availability: only the active server takes the gateways
            accepts: () => (scale && scale.enabled) ? scale.isReady() : (!ha || ha.role() === haModule.Role.active)
        });
    }

    // project in PostgreSQL shared by several FUXA: reload when another instance changes it
    prjstorage.onExternalChange(storeChanges.onProjectStorageChange);
    // editors of the other servers of the store (docs/specs/003-editing-together ADR-004)
    prjstorage.onPresence && prjstorage.onPresence((message, origin) => presence.onRemote(message, origin));

    // live channel: every socket is attached to the running project room if its user may access it
    live.init({
        io: io,
        logger: logger,
        // the views are open when only the editor is secured (secureOnlyEditor): no sign in, no project permission
        isSecure: () => !!(settings && settings.secureEnabled && !settings.secureOnlyEditor),
        socketPermission: sockets.getSocketPermission,
        isAdmin: sockets.isSocketLiveAdmin,
        projectSource: runningProjectSource,
        projectPermission: (name) => prjstorage.getProjectPermission(name),
        requestedProject: (socket) => socket && socket.handshake && socket.handshake.query ? socket.handshake.query.project : null,
        resolveProject: async (name) => {
            const prt = projectRuntimes && projectRuntimes.findByName(name);
            return prt ? { id: prt.id, name: prt.name } : null;
        },
        projectName: (id) => {
            const prt = projectRuntimes && projectRuntimes.get(id);
            return prt ? prt.name : null;
        },
        // a socket moved to another project (switch, permission) no longer edits a view of the old one
        onLeave: (socket, projectId) => presence.leave(socket, projectId)
    });

    // values to the views: only to the subscribed sockets, grouped in a window (spec 021, ADR-006).
    // Without the liveValues setting (older settings not merged, tests) every change is sent at once.
    if (valueDispatcher) {
        valueDispatcher.close();
    }
    valueDispatcher = valueDispatcherModule.create({
        windowMs: () => (settings && settings.liveValues && typeof settings.liveValues.windowMs === 'number') ? settings.liveValues.windowMs : 0,
        deniedOf: (socket, projectId) => {
            const tp = sockets.tagPermissionForProject(projectId);
            return tp.isActive() ? sockets.getSocketReadFilter(socket, tp).denied : null;
        },
        logger: logger,
        metrics: metrics
    });

    // projects that run in addition to the open one: own devices and DAQ, values to their room
    projectRuntimes = projectRuntimeManager.create({
        logger: logger,
        settings: () => settings,
        getProjectId: (name) => prjstorage.getProjectId(name),
        openProject: runningProjectSource,
        factory: (prj) => projectRuntimeModule.create({
            project: prj,
            runtime: runtime,
            readProject: (pid) => project.readProject(pid),
            getDeviceSecurity: (name, pid) => prjstorage.getSection(prjstorage.TableType.DEVICESSECURITY, name, pid).then(rows => rows && rows[0]),
            devicesFactory: devices.create,
            daqFactory: daqstorage.create,
            sendValues: sockets.sendDeviceValuesTo,
            sendStatus: (pid, event) => live.emitToProject(pid, Events.IoEventTypes.DEVICE_STATUS, event),
            // alarms, notifications and scripts of the project (spec 021 stage 4)
            managers: { alarms: alarms.create, notificator: notificator.create, scripts: scripts.create },
            alarmStoreOf: (pid) => (typeof alarms.storeOf === 'function' ? alarms.storeOf(pid) : undefined),
            sendAlarmsStatus: (pid) => sockets.updateAlarmsStatusOf(pid),
            sendScriptConsole: (pid, output) => sockets.scriptConsoleOutput(output, pid),
            sendScriptCommand: (pid, command) => live.emitToProject(pid, Events.IoEventTypes.SCRIPT_COMMAND, command),
            scheduler: (typeof schedulerService.create === 'function' && typeof schedulerStorage.forProject === 'function')
                ? { create: schedulerService.create, storageOf: (pid) => schedulerStorage.forProject(pid) } : undefined,
            io: io,
            live: live
        })
    });

    // high availability: one active server per project on a PostgreSQL store (docs/specs/004-high-availability)
    var leaseStore = null;
    const lease = () => leaseStore || (leaseStore = pgLeaseModule.create({ settings: settings, logger: logger }));
    ha = haModule.create({
        settings: settings,
        logger: logger,
        leaseStore: {
            claim: (pid, node, seconds) => lease().claim(pid, node, seconds),
            release: (node) => lease().release(node)
        },
        projectId: async () => (await runningProjectSource()).id,
        onChange: onHaRoleChange
    });

    events.on('project-device:change', updateDevice);
    events.on('device-value:changed', sockets.updateDeviceValues);
    events.on('device-status:changed', sockets.updateDeviceStatus);
    events.on('alarms-status:changed', sockets.updateAlarmsStatus);
    events.on('tag-change:subscription', sockets.subscriptionTagChange);
    events.on('script-console', (output) => sockets.scriptConsoleOutput(output));
    if (typeof users.onUserChange === 'function') {
        users.onUserChange(sockets.onUserChange);
    }
    if (typeof users.onSessionEnd === 'function') {
        users.onSessionEnd(sockets.onSessionEnd);
    }

    io.on('connection', sockets.onConnection);

    setInterval(() => {
        live.emitToAll(Events.IoEventTypes.ALIVE, { message: 'FUXA server is alive!' });
    }, (settings.heartbeatIntervalSec || 10) * 1000);
}

function start() {
    runtimeStarted = true;
    gatewayHub && gatewayHub.notifyChanged();
    return project.load().then(async () => {
        if (scale.enabled) {
            // scaled mode: processing starts once the checks pass (scale.onReady), retried meanwhile
            await scale.start();
            if (scale.isReady()) {
                await startProcessing();
            } else {
                await live.reattachAll();
                logger.warn('runtime: scaled mode, waiting for the PostgreSQL project store and Redis', true);
            }
            return true;
        }
        // high availability: the first claim of the lease decides if this server processes the project
        await ha.start();
        if (ha.role() === haModule.Role.active) {
            await startProcessing();
        } else {
            // standby: editor and views only; the running project may have changed: move the clients
            await live.reattachAll();
            logger.info('runtime: standby, the project is processed by the active server', true);
        }
        return true;
    }).catch(function (err) {
        logger.error('runtime.failed-to-start: ' + (err && err.message ? err.message : err));
        throw err;
    });
}

/**
 * Process the open project: project runtimes, devices, alarms, notifications, scripts, jobs and scheduler.
 * Only on the active server (docs/specs/004-high-availability); always with high availability off.
 */
function startProcessing() {
    if (processing) {
        return processingReady;
    }
    processing = true;
    if (scale.enabled) {
        // a failed start is tried again when the checks pass again (scale.onReady)
        processingReady = _startScaled().catch(err => {
            processing = false;
            processingReady = null;
            throw err;
        });
        return processingReady;
    }
    processingReady = (async () => {
        // the projects that run in addition to the open one, before the clients attach to them
        await projectRuntimes.reconcile();
        // the running project may have changed: move the clients to its room
        await live.reattachAll();
        await schedulerInitPromise.then(() => schedulerService.loadSchedulers());
        const results = await Promise.all([
            devices.start().then(() => true, err => logger.error('runtime.failed-to-start-devices: ' + err)),
            alarmsMgr.start().then(() => true, err => logger.error('runtime.failed-to-start-alarms: ' + err)),
            notificatorMgr.start().then(() => true, err => logger.error('runtime.failed-to-start-notificator: ' + err)),
            scriptsMgr.start().then(() => true, err => logger.error('runtime.failed-to-start-scripts: ' + err)),
            jobsMgr.start().then(() => true, err => logger.error('runtime.failed-to-start-jobs: ' + err))
        ]);
        if (results.some(result => result !== true)) {
            throw new Error('runtime: a manager failed to start');
        }
        return true;
    })();
    return processingReady;
}

/**
 * Scaled mode (spec 021 design §4–§5): the node of the open project with its role (runtime/scale/node.js).
 * The projects of runtimeProjects are not run in scaled mode (one project spread over the nodes).
 */
async function _startScaled() {
    if (Array.isArray(settings.runtimeProjects) && settings.runtimeProjects.length) {
        logger.warn('runtime: scaled mode runs only the open project, runtimeProjects is ignored');
    }
    await live.reattachAll();
    await schedulerInitPromise;
    await scale.startNode({
        runtime: runtime,
        project: project,
        projectSource: runningProjectSource,
        devices: devices,
        events: events,
        tagPermission: tagPermission,
        hub: gatewayHub,
        metrics: metrics,
        dispatch: (event) => sockets.sendDeviceValuesTo(undefined, event),
        emitToRunning: (name, data) => (name === Events.IoEventTypes.SCRIPT_CONSOLE
            ? sockets.scriptConsoleOutput(data) : live.emitToRunning(name, data)),
        alarmsStatusChanged: () => sockets.updateAlarmsStatus(),
        holder: {
            create: projectRuntimeModule.create,
            daqFactory: daqstorage.create,
            managers: { alarms: alarms.create, notificator: notificator.create, scripts: scripts.create },
            alarmStoreOf: (pid) => (typeof alarms.storeOf === 'function' ? alarms.storeOf(pid) : undefined),
            scheduler: (typeof schedulerService.create === 'function' && typeof schedulerStorage.forProject === 'function')
                ? { create: schedulerService.create, storageOf: (pid) => schedulerStorage.forProject(pid) } : undefined,
            getDeviceSecurity: (name, pid) => prjstorage.getSection(prjstorage.TableType.DEVICESSECURITY, name, pid).then(rows => rows && rows[0])
        }
    });
    return true;
}

/**
 * Stop processing the open project (runtime stop, or this server became standby)
 */
function stopProcessing() {
    if (!processing) {
        return Promise.resolve(true);
    }
    processing = false;
    const previous = processingReady || Promise.resolve();
    processingReady = null;
    if (scale.enabled) {
        return previous.catch(() => {}).then(() => scale.stopNode()).catch(err => {
            logger.error('runtime.failed-to-stop-scaled-node: ' + (err && err.message || err));
        }).then(() => true);
    }
    return previous.catch(() => {}).then(() => Promise.all([
        devices.stop().catch(function (err) {
            logger.error('runtime.failed-to-stop-devices: ' + err);
        }),
        alarmsMgr.stop().catch(function (err) {
            logger.error('runtime.failed-to-stop-alarms: ' + err);
        }),
        notificatorMgr.stop().catch(function (err) {
            logger.error('runtime.failed-to-stop-notificatorMgr: ' + err);
        }),
        scriptsMgr.stop().catch(function (err) {
            logger.error('runtime.failed-to-stop-scriptsMgr: ' + err);
        }),
        schedulerService.stopAllSchedulers().catch(function (err) {
            logger.error('runtime.failed-to-stop-schedulers: ' + err);
        }),
        jobsMgr.stop().catch(function (err) {
            logger.error('runtime.failed-to-stop-jobsMgr: ' + err);
        }),
        (projectRuntimes ? projectRuntimes.stopAll() : Promise.resolve()).catch(function (err) {
            logger.error('runtime.failed-to-stop-project-runtimes: ' + err);
        })
    ])).then(() => true);
}

/**
 * The role of this server changed (high availability lease)
 */
function onHaRoleChange(role) {
    if (role === haModule.Role.active) {
        startProcessing().catch(err => logger.error(`runtime: start as active server failed: ${err && err.message || err}`));
    } else {
        gatewayHub && gatewayHub.closeAll && gatewayHub.closeAll('standby');
        stopProcessing().then(() => live.reattachAll()).catch(err => {
            logger.error(`runtime: stop as standby server failed: ${err && err.message || err}`);
        });
    }
}

function stop() {
    return stopProcessing();
}

/**
 * Process end: give up the high availability lease, so a standby server takes over at once
 */
function shutdown() {
    // the other servers drop the editors of this one at once
    return Promise.resolve(presence.stop()).catch(() => {}).then(() => Promise.all([ha.stop(), scale && scale.stop()]));
}

function update(cmd, data) {
    return new Promise(function (resolve, reject) {
        try {
            gatewayHub && gatewayHub.notifyChanged();
            if (!processing) {
                // standby: the active server applies the change (it is notified through the store)
                resolve(true);
                return;
            }
            const node = cluster();
            if (node) {
                // scaled mode: the owners of the changed devices restart them, the project worker reloads (FR-22)
                node.projectChanged().then(() => resolve(true)).catch(err => {
                    logger.error('runtime: scaled project change: ' + (err && err.message || err));
                    reject(err);
                });
                return;
            }
            if (cmd === project.ProjectDataCmdType.SetDevice) {
                devices.updateDevice(data);
                alarmsMgr.reset();
            } else if (cmd === project.ProjectDataCmdType.DelDevice) {
                devices.removeDevice(data);
                alarmsMgr.reset();
            } else if (cmd === project.ProjectDataCmdType.SetAlarm || cmd === project.ProjectDataCmdType.DelAlarm) {
                alarmsMgr.reset();
                notificatorMgr.reset();
            } else if (cmd === project.ProjectDataCmdType.SetNotification || cmd === project.ProjectDataCmdType.DelNotification) {
                notificatorMgr.reset();
            } else if (cmd === project.ProjectDataCmdType.SetScript) {
                scriptsMgr.updateScript(data);
            } else if (cmd === project.ProjectDataCmdType.DelScript) {
                scriptsMgr.removeScript(data);
            } else if (cmd === project.ProjectDataCmdType.SetView || cmd === project.ProjectDataCmdType.DelView) {
                schedulerInitPromise.then(() => schedulerService.reconcileProjectSchedulers()).then(() => {
                    resolve(true);
                }).catch(err => {
                    logger.error('runtime.failed-to-reconcile-schedulers: ' + err);
                    reject(err);
                });
                return;
            } else if (cmd === project.ProjectDataCmdType.SetReport || cmd === project.ProjectDataCmdType.DelReport) {
                jobsMgr.reset();
            }
            resolve(true);
        } catch (err) {
            if (err.stack) {
                logger.error(err.stack);
            } else {
                logger.error(err);
            }
            reject();
        }
    });
}

function restart(clear) {
    return new Promise(function (resolve, reject) {
        try {
            stop().then(async function () {
                if (clear) {
                    alarmsMgr.clear();
                    notificatorMgr.clear();
                }
                await usersSync.applyStoreChange();
                logger.info('runtime.update-project: stopped!', true);
                await pluginsSync.syncWithStore();
                start().then(function () {
                    logger.info('runtime.update-project: restart!');
                    resolve(true);
                }).catch(function (err) {
                    logger.error('runtime.update-project-start: ' + err);
                    reject();
                });
            }).catch(function (err) {
                logger.error('runtime.update-project-stop: ' + err);
                reject();
            });
        } catch (err) {
            if (err.stack) {
                logger.error(err.stack);
            } else {
                logger.error(err);
            }
            reject();
        }
    });
}

function updateDevice(event) {
    console.log('emit updateDevice: ' + event);
}

/**
 * The running project for the live channel: { id, name }
 */
async function runningProjectSource() {
    const current = prjstorage.getCurrent();
    const name = current ? current.project : '';
    const id = await prjstorage.getProjectId(name);
    return { id: id, name: name || 'default' };
}

var runtime = module.exports = {
    init: init,
    project: project,
    users: users,
    plugins: plugins,
    start: start,
    stop: stop,
    update: update,
    restart: restart,
    saveSecurity: usersSync.saveSecurity,
    signOutUsers: usersSync.signOutUsers,

    get io() { return io },
    get logger() { return logger },
    get settings() { return settings },
    get devices() { return devicesNow() },
    get daqStorage() { return daqstorage },
    get schedulerStorage() { return schedulerStorage },
    get schedulerService() { return schedulerService },
    get recipeStorage() { return recipeStorage },
    get recipeService() { return recipeService },
    get alarmsMgr() { return alarmsNow() },
    get notificatorMgr() { return notificatorMgr },
    get scriptsMgr() { return scriptsNow() },
    get jobsMgr() { return jobsMgr },
    // scaled mode: on a worker the gateway proxies use the remote hub (spec 021 §5.5)
    get gatewayHub() { const node = cluster(); return node ? node.gatewayHub : gatewayHub },
    get live() { return live },
    get projectRuntimes() { return projectRuntimes },
    get ha() { return ha },
    get scale() { return scale },
    get metrics() { return metrics },
    isProcessing: () => processing,
    shutdown: shutdown,
    emitDeviceValues: sockets.sendDeviceValues,
    events: events,
    scriptSendCommand: sockets.scriptSendCommand,
    checkPermissionEnabled: permissions.checkPermissionEnabled,
    checkPermission: permissions.checkPermission,
    get socketPool() { return socketPool },
    get socketMutex() {return socketMutex },
    get apiKeys() { return apiKeys },
    localization: localization
}
