/**
 * Project changes of the other servers of a shared PostgreSQL project storage: collected, then applied to the running
 * project (what each changed table needs is decided by ./external-change.js).
 */

'use strict';

const Events = require('../events');

const EXTERNAL_CHANGE_DELAY = 1000;

/**
 * @param {*} ctx runtime context (see runtime/index.js)
 * @param {*} pluginsSync runtime/plugins/store-sync
 * @param {*} usersSync runtime/users/store-sync
 */
function create(ctx, pluginsSync, usersSync) {
    const externalChange = { timer: null, tables: new Set(), reconnected: false, unscoped: false, running: false };
    const _syncRecordedPlugins = pluginsSync.syncRecorded;
    const _syncSecurity = usersSync.syncSecurity;

    /**
     * Project changed by another FUXA instance on the same storage (PostgreSQL NOTIFY)
     * The changes are collected for EXTERNAL_CHANGE_DELAY ms (a project save writes several tables), then:
     * reload the project and update only the devices / managers that use the changed tables
     * (see project/external-change.js), a full restart only when the listener reconnected.
     * Then the clients reload the project.
     * @param {*} change { tables, reconnected }
     */
    function onProjectStorageChange(change) {
        if (change && change.plugins) {
            // plugin list of the store changed by another FUXA (spec 019): not the project
            _syncRecordedPlugins('changed by another FUXA');
            return;
        }
        if (change && change.security) {
            // security settings changed by another FUXA on the same users store: not the project
            _syncSecurity('changed by another FUXA');
            return;
        }
        ctx.gatewayHub && ctx.gatewayHub.notifyChanged();
        if (change && Array.isArray(change.otherProjects)) {
            // only other projects changed: the open project is untouched, their project runtimes reload
            if (ctx.projectRuntimes) {
                change.otherProjects.forEach(pid => ctx.projectRuntimes.reloadProject(pid).catch(err => {
                    ctx.logger.error(`runtime: reload of project runtime ${pid} failed: ${err && err.message ? err.message : err}`);
                }));
            }
            return;
        }
        (change && change.tables || []).forEach(table => externalChange.tables.add(table));
        if (change && change.reconnected) {
            externalChange.reconnected = true;
            _syncRecordedPlugins('listener reconnected');     // a plugin notice may be lost
        }
        if (!change || !change.scoped) {
            externalChange.unscoped = true;     // may concern the project runtimes too
        }
        clearTimeout(externalChange.timer);
        externalChange.timer = setTimeout(_applyExternalChange, EXTERNAL_CHANGE_DELAY);
    }

    async function _applyExternalChange() {
        externalChange.timer = null;
        if (!ctx.runtimeStarted) {
            // the start loads the current project
            externalChange.tables.clear();
            return;
        }
        if (externalChange.running) {
            externalChange.timer = setTimeout(_applyExternalChange, EXTERNAL_CHANGE_DELAY);
            return;
        }
        const tables = Array.from(externalChange.tables);
        const reconnected = externalChange.reconnected;
        const unscoped = externalChange.unscoped;
        externalChange.tables.clear();
        externalChange.reconnected = false;
        externalChange.unscoped = false;
        if (!tables.length) {
            return;
        }
        externalChange.running = true;
        try {
            // listener reconnected: notifications may be lost, what changed is unknown, restart
            ctx.logger.info(`runtime: project changed by another FUXA instance (${reconnected ? 'listener reconnected' : tables.join(', ')}), ` +
                (reconnected ? 'restart' : 'reload project'), true);
            if (reconnected) {
                await ctx.restart(false);
            } else if (!ctx.processing) {
                // standby: only the project data, for the editor and the views
                await ctx.project.load();
            } else if (ctx.cluster()) {
                // scaled mode: every node reloads the project, a worker restarts only the devices it runs (FR-22)
                await ctx.project.load();
                const applied = await ctx.cluster().projectChanged();
                if (applied.updated.length || applied.removed.length) {
                    ctx.logger.info(`runtime: applied the external change, devices restarted: [${applied.updated.join(', ')}]` +
                        `, stopped: [${applied.removed.join(', ')}]`, true);
                }
            } else {
                const applied = await ctx.externalChangeApply.applyExternalChange(tables, {
                    project: ctx.project, devices: ctx.devices, alarmsMgr: ctx.alarmsMgr, notificatorMgr: ctx.notificatorMgr,
                    scriptsMgr: ctx.scriptsMgr, jobsMgr: ctx.jobsMgr
                });
                if (applied.devices.updated.length || applied.devices.removed.length || applied.reset.length) {
                    ctx.logger.info(`runtime: applied the external change, devices restarted: [${applied.devices.updated.join(', ')}]` +
                        `, removed: [${applied.devices.removed.join(', ')}], reset: [${applied.reset.join(', ')}]`, true);
                }
                await ctx.schedulerInitPromise.then(() => ctx.schedulerService.reconcileProjectSchedulers());
            }
            // a change without project ids (older versions, not project-scoped): the project runtimes reload too
            if (ctx.projectRuntimes && (unscoped || reconnected)) {
                await ctx.projectRuntimes.reloadAll();
            }
            ctx.live.emitToRunning(Events.IoEventTypes.PROJECT_CHANGED, { tables: tables, project: ctx.live.runningProject() });
        } catch (err) {
            ctx.logger.error(`runtime: reload of the project changed by another FUXA instance failed! ${err && err.message ? err.message : err}`);
        } finally {
            externalChange.running = false;
        }
    }

    return {
        onProjectStorageChange: onProjectStorageChange
    };
}

module.exports = { create };
