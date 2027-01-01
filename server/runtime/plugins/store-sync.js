/**
 * The plugins recorded in the project store, installed on this server when they are missing
 * (docs/specs/018-plugins-in-project-store, 019).
 */

'use strict';

/**
 * @param {*} ctx runtime context (see runtime/index.js)
 */
function create(ctx) {
    let pluginsStoreKey = null;     // project store the plugins were last synced with (prjstorage.storeKey())
    let pluginsInitPromise = null;
    const pluginsSync = { running: false, again: false };

    /**
     * Plugins after the project store is open (docs/specs/018-plugins-in-project-store ADR-002): the
     * recorded plugins this server is missing are installed before the runtime starts. Without the
     * store, the installed plugins are loaded as before. init-plugins-ok is emitted in every case.
     */
    function _initPlugins(storeOpen) {
        pluginsStoreKey = storeOpen ? ctx.prjstorage.storeKey() : null;
        pluginsInitPromise = ctx.plugins.init(ctx.settings, ctx.logger, storeOpen ? ctx.prjstorage.pluginStore() : null).then(result => {
            ctx.logger.info('runtime init plugins successful!', true);
            ctx.events.emit('init-plugins-ok');
        }).catch(function (err) {
            ctx.logger.error('runtime.failed-to-init plugins: ' + (err && err.message ? err.message : err));
            ctx.events.emit('init-plugins-ok');
        });
    }

    /**
     * After a switch to another project store (ADR-004): install the plugins it records and this server
     * is missing, before the runtime starts again. Another project of the same store changes nothing.
     */
    async function _syncPluginsWithStore() {
        const storeKeyNow = ctx.prjstorage.storeKey();
        if (!storeKeyNow || storeKeyNow === pluginsStoreKey) {
            return false;
        }
        pluginsStoreKey = storeKeyNow;
        ctx.logger.info('runtime: the project store changed, checking its recorded plugins', true);
        await ctx.plugins.syncWithStore(ctx.prjstorage.pluginStore());
        return true;
    }

    /**
     * Install the plugins recorded in the store that this server is missing, while it runs (spec 019):
     * after another server changed the list, or after the change listener reconnected. One sync at a
     * time (a request during a sync runs once after it). A plugin installed here restarts the runtime
     * when it processes the project, so the devices that need the new driver start.
     */
    function _syncRecordedPlugins(reason) {
        if (!pluginsInitPromise) {
            return Promise.resolve();       // the plugins start with the current list
        }
        if (pluginsSync.running) {
            pluginsSync.again = true;
            return pluginsSync.running;
        }
        pluginsSync.running = (async () => {
            try {
                await pluginsInitPromise;
                do {
                    pluginsSync.again = false;
                    const result = await ctx.plugins.syncWithStore(ctx.prjstorage.pluginStore());
                    const installed = result && result.installed || [];
                    if (installed.length) {
                        ctx.logger.info(`runtime: plugins recorded in the project store installed (${reason}): ${installed.join(', ')}`, true);
                        if (ctx.runtimeStarted && ctx.processing) {
                            await ctx.restart(false);
                        }
                    }
                } while (pluginsSync.again);
            } catch (err) {
                ctx.logger.error(`runtime: plugin sync failed (${reason}): ${err && err.message ? err.message : err}`);
            } finally {
                pluginsSync.running = false;
            }
        })();
        return pluginsSync.running;
    }

    return {
        init: _initPlugins,
        syncWithStore: _syncPluginsWithStore,
        syncRecorded: _syncRecordedPlugins
    };
}

module.exports = { create };
