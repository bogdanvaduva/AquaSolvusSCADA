/**
 * The other socket requests: editor presence, alarms status, host interfaces, recipe cancel.
 */

'use strict';

const Events = require('../events');
const utils = require('../utils');

/**
 * @param {*} ctx runtime context (see runtime/index.js)
 * @param {*} tools the functions of ./users, ./sender and ./scope
 * @returns register(socket)
 */
function create(ctx, tools) {
    const { isSocketAdminAuthorized, isSocketWriteAuthorized, updateAlarmsStatus, requireScope, requireOpenProject } = tools;

    return function register(socket) {
        // the editor tells the view it is editing, the other editors of the project are told
        socket.on(Events.IoEventTypes.EDITOR_PRESENCE, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.EDITOR_PRESENCE))) {
                return;
            }
            if (!isSocketAdminAuthorized(socket)) {
                ctx.logger.warn(`${Events.IoEventTypes.EDITOR_PRESENCE}: unauthorized request from ${socket.userId || 'guest'}`);
                return;
            }
            ctx.presence.set(socket, message && message.viewId);
        });
        // client ask alarms status
        socket.on(Events.IoEventTypes.ALARMS_STATUS, async (message) => {
            // the alarms of the socket's project: the open project or a project runtime (spec 021 TASK-013)
            const scope = await requireScope(socket, Events.IoEventTypes.ALARMS_STATUS);
            if (!scope) {
                return;
            }
            if (message === 'get') {
                updateAlarmsStatus(socket, scope);
            }
        });
        // client ask host interfaces
        socket.on(Events.IoEventTypes.HOST_INTERFACES, (message) => {
            try {
                if (!isSocketAdminAuthorized(socket)) {
                    ctx.logger.warn(`${Events.IoEventTypes.HOST_INTERFACES}: unauthorized request from ${socket.userId || 'guest'}`);
                    return;
                }
                if (message === 'get') {
                    message = {};
                    utils.getHostInterfaces().then(result => {
                        message.result = result;
                        socket.emit(Events.IoEventTypes.HOST_INTERFACES, message);
                    }).catch(function (err) {
                        ctx.logger.error(`${Events.IoEventTypes.HOST_INTERFACES}: ${err}`);
                        message.error = err;
                        socket.emit(Events.IoEventTypes.HOST_INTERFACES, message);
                    });
                } else {
                    ctx.logger.error(`${Events.IoEventTypes.HOST_INTERFACES}: wrong message`);
                    message.error = 'wrong message';
                    socket.emit(Events.IoEventTypes.HOST_INTERFACES, message);
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.HOST_INTERFACES}: ${err}`);
            }
        });
        // client cancel recipe execution
        socket.on('recipe:cancel-execution', async (message) => {
            if (!(await requireOpenProject(socket, 'recipe:cancel-execution'))) {
                return;
            }
            try {
                if (!isSocketWriteAuthorized(socket)) {
                    ctx.logger.warn('recipe:cancel-execution: unauthorized request from ' + (socket.userId || 'guest'));
                    return;
                }
                if (message && message.recipeId) {
                    ctx.recipeService.cancelRecipe(message.recipeId);
                }
            } catch (err) {
                ctx.logger.error('recipe:cancel-execution: ' + err);
            }
        });
    };
}

module.exports = { create };
