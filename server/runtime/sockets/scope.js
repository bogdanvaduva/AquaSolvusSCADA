/**
 * The project a socket works on: the open project or a project runtime. The request handlers wait here for the attach of
 * the socket (live channel) before they answer.
 */

'use strict';

/**
 * @param {*} ctx runtime context (see runtime/index.js)
 * @param {*} sender ./sender
 */
function create(ctx, sender) {
    const { sendDeviceValues, sendDeviceValuesTo, updateDeviceValues } = sender;

    /**
     * Wait for the attach of the socket to the running project (live channel, ADR-004):
     * true if attached, otherwise false and the refusal is logged
     */
    async function requireProject(socket, event) {
        if (await ctx.live.whenAttached(socket)) {
            return true;
        }
        ctx.logger.warn(`${event}: refused, socket not attached to a project (${socket && socket.userId || 'guest'})`);
        return false;
    }

    /**
     * The runtime that serves the requests of the socket: the open project or a project runtime
     * (docs/specs/002-project-runtimes). null if the socket's project has no runtime.
     * @returns { open, projectId, devices, daqStorage, sendValues(event) }
     */
    function scopeOf(socket) {
        const projectId = socket ? socket.projectId : null;
        const open = ctx.live.runningProject();
        if (projectId === null || projectId === undefined || (open && Number(open.id) === Number(projectId))) {
            return { open: true, projectId: open ? open.id : null, devices: ctx.devicesNow(), daqStorage: ctx.daqstorage, tagPermission: ctx.tagPermission, sendValues: ctx.cluster() ? sendDeviceValues : updateDeviceValues };
        }
        const prt = ctx.projectRuntimes && ctx.projectRuntimes.get(projectId);
        if (!prt) {
            return null;
        }
        return {
            open: false, projectId: prt.id, devices: prt.devices, daqStorage: prt.daqStorage,
            tagPermission: (prt.devices && prt.devices.tagPermission) || ctx.tagPermission,
            sendValues: (event) => sendDeviceValuesTo(prt.id, event)
        };
    }

    /**
     * requireProject, then the scope of the socket (see scopeOf), or null when refused
     */
    async function requireScope(socket, event) {
        if (!(await requireProject(socket, event))) {
            return null;
        }
        const scope = scopeOf(socket);
        if (!scope) {
            ctx.logger.warn(`${event}: refused, project ${socket.projectId} has no runtime (${socket.userId || 'guest'})`);
        }
        return scope;
    }

    /**
     * Editor and alarm requests: only for a socket of the open project
     */
    async function requireOpenProject(socket, event) {
        const scope = await requireScope(socket, event);
        if (scope && !scope.open) {
            ctx.logger.warn(`${event}: refused, only for the open project (${socket.userId || 'guest'})`);
            return false;
        }
        return !!scope;
    }

    /**
     * The tag-permission index of the socket's project (spec 012): each running project
     * has its own devices manager and its own index; the open project uses the default one.
     */
    function tagPermissionOf(socket) {
        const scope = scopeOf(socket);
        return (scope && scope.tagPermission) || ctx.tagPermission;
    }

    return {
        requireScope: requireScope,
        requireOpenProject: requireOpenProject,
        tagPermissionOf: tagPermissionOf
    };
}

module.exports = { create };
