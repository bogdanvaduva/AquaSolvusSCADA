/**
 * What the server sends to the views and editors: device values (only the readable tags of each user) and status,
 * alarms status, script console and commands. Everything goes through the live channel (runtime/live).
 */

'use strict';

const Events = require('../events');
const metrics = require('../metrics');
const liveModule = require('../live');

/**
 * @param {*} ctx runtime context (see runtime/index.js)
 * @param {*} socketUsers ./users
 */
function create(ctx, socketUsers) {
    const { getSocketPermission, isSocketAdminAuthorized } = socketUsers;
    const tagsSubscription = new Map();

    /**
     * Transmit the device values to the clients of the running project
     * @param {*} event
     */
    function updateDeviceValues(event) {
        try {
            const node = ctx.cluster();
            if (node) {
                // scaled mode: a local device's values go to the bus, the views get them from there
                node.publishLocal(event);
                return;
            }
            sendDeviceValues(event);
            tagsSubscription.forEach((key, value) => {
                if (event.values[value]) {
                    ctx.events.emit('tag-value:changed', event.values[value]);
                }
            });
        } catch (err) {
            ctx.logger.error('Error updating device values: ' + err.message);
        }
    }

    /**
     * Send device values to the clients of the running project: all of them (broadcastAll)
     * or only the tags each client subscribed to. Used also by the scheduler (runtime.emitDeviceValues).
     * @param {*} event { id: device id, values: { tagId: { id, value, timestamp, quality } } }
     */
    function sendDeviceValues(event) {
        sendDeviceValuesTo(undefined, event);
    }

    /**
     * Send device values to the clients of a project: projectId undefined is the open project,
     * else a project runtime (docs/specs/002-project-runtimes)
     */
    function sendDeviceValuesTo(projectId, event) {
        metrics.counter('values.in').inc(event && event.values ? Object.keys(event.values).length : 0);
        const forEachSocket = (projectId === undefined) ? ctx.live.forEachSocketInRunning : (fn) => ctx.live.forEachSocketInProject(projectId, fn);
        const emit = (projectId === undefined) ? ctx.live.emitToRunning : (name, data) => ctx.live.emitToProject(projectId, name, data);
        try {
            //!TOFIX
            // Tag read permission: no check here, each socket has its read filter computed at the subscription
            const tp = tagPermissionForProject(projectId);
            const tagPermissionActive = tp.isActive();
            if (ctx.settings.broadcastAll === false) {
                // only the subscribed and readable tags, to the sockets of the project room, grouped (spec 021)
                const room = (projectId === undefined) ? ctx.live.runningRoom() : liveModule.roomOf(projectId);
                ctx.valueDispatcher.push(room, projectId, event);
            } else if (tagPermissionActive && tp.hasRestrictedTags(event.id)) {
                // device with restricted tags: group the sockets with the same not readable tags
                // (same Set per user permission), one payload and one encoding per group
                const groups = new Map();                   // denied Set => [socket]
                forEachSocket((socket) => {
                    try {
                        const denied = getSocketReadFilter(socket, tp).denied;
                        let group = groups.get(denied);
                        if (!group) {
                            group = [];
                            groups.set(denied, group);
                        }
                        group.push(socket);
                    } catch (err) {
                        ctx.logger.error(`${Events.IoEventTypes.DEVICE_VALUES}: ${err.message}`);
                    }
                });
                const allTags = Object.values(event.values);
                groups.forEach((groupSockets, denied) => {
                    const tags = denied.size ? allTags.filter((tag) => !denied.has(tag.id)) : allTags;
                    const data = {
                        id: event.id,
                        values: tagsToSend(tags)
                    };
                    groupSockets.forEach((socket) => socket.emit(Events.IoEventTypes.DEVICE_VALUES, data));
                });
            } else {
                emit(Events.IoEventTypes.DEVICE_VALUES, {
                    id: event.id,
                    values: tagsToSend(event.values)
                });
            }
        } catch (err) {
            ctx.logger.error('Error sending device values: ' + err.message);
        }
    }

    /**
     * The tag-permission index of a project: undefined is the open project, else a project runtime
     */
    function tagPermissionForProject(projectId) {
        if (projectId === undefined) {
            return ctx.tagPermission;
        }
        const prt = ctx.projectRuntimes && ctx.projectRuntimes.get(projectId);
        return (prt && prt.devices && prt.devices.tagPermission) || ctx.tagPermission;
    }

    /**
     * Return the tag read filter of the socket: computed at the subscription and recomputed only
     * if the permissions changed (version), never at the values change.
     * { version, denied: Set of all not readable tags (shared per user permission), allowed: Set of subscribed readable tags }
     * @param {*} socket
     * @param {*} tp tag-permission index of the socket's project
     */
    function getSocketReadFilter(socket, tp) {
        const version = tp.getVersion();
        let filter = socket.tagsReadFilter;
        if (!filter || filter.version !== version || filter.tagPermission !== tp) {
            const denied = tp.getDeniedReadAll(getSocketPermission(socket));
            const subscriptions = Array.isArray(socket.tagsClientSubscriptions) ? socket.tagsClientSubscriptions : [];
            filter = {
                version: version,
                tagPermission: tp,
                denied: denied,
                allowed: new Set(denied.size ? subscriptions.filter((id) => !denied.has(id)) : subscriptions)
            };
            socket.tagsReadFilter = filter;
        }
        return filter;
    }

    function tagsToSend(tags) {
        return Object.values(tags).map(tag => ({
            id: tag.id,
            value: tag.value,
            timestamp: tag.timestamp,
            quality: tag.quality
        }));
    }

    function subscriptionTagChange(tagid) {
        try {
            tagsSubscription.set(tagid, true);
        } catch (err) {
        }
    }

    /**
     * Transmit the device status to the clients of the running project
     * @param {*} event
     */
    function updateDeviceStatus(event) {
        try {
            if (ctx.scale && ctx.scale.enabled) {
                // scaled mode: the status reaches the views through the bus (live bridge)
                return;
            }
            ctx.live.emitToRunning(Events.IoEventTypes.DEVICE_STATUS, event);
        } catch (err) {
        }
    }

    function updateAlarmsStatus(socket, scope) {
        try {
            if (socket) {
                const prt = scope && !scope.open && ctx.projectRuntimes ? ctx.projectRuntimes.get(scope.projectId) : null;
                const mgr = scope && !scope.open ? (prt && prt.alarmsMgr) : ctx.alarmsNow();
                if (!mgr) {
                    return;
                }
                mgr.getAlarmsStatus(getSocketPermission(socket)).then(function (result) {
                    socket.emit(Events.IoEventTypes.ALARMS_STATUS, result);
                }).catch(function (err) {
                    if (err) {
                        ctx.logger.error('runtime.failed-to-update-alarms: ' + err);
                    }
                });
            } else {
                const mgr = ctx.alarmsNow();
                ctx.live.forEachSocketInRunning((clientSocket) => {
                    mgr.getAlarmsStatus(getSocketPermission(clientSocket)).then(function (result) {
                        clientSocket.emit(Events.IoEventTypes.ALARMS_STATUS, result);
                    }).catch(function (err) {
                        if (err) {
                            ctx.logger.error('runtime.failed-to-update-alarms: ' + err);
                        }
                    });
                });
            }
        } catch (err) {
            ctx.logger.error('runtime.failed-to-update-alarms: ' + err);
        }
    }

    /**
     * The alarms status of a project runtime to the sockets of its room (spec 021 stage 4); the open
     * project goes through updateAlarmsStatus
     * @param {*} projectId
     */
    function updateAlarmsStatusOf(projectId) {
        const prt = ctx.projectRuntimes && ctx.projectRuntimes.get(projectId);
        const mgr = prt && prt.alarmsMgr;
        if (!mgr) {
            return;
        }
        ctx.live.forEachSocketInProject(projectId, (clientSocket) => {
            mgr.getAlarmsStatus(getSocketPermission(clientSocket)).then(function (result) {
                clientSocket.emit(Events.IoEventTypes.ALARMS_STATUS, result);
            }).catch(function (err) {
                if (err) {
                    ctx.logger.error('runtime.failed-to-update-alarms: ' + err);
                }
            });
        });
    }

    /**
     * Trasmit the scripts console output to the admin sockets only: it is read by the script editor and
     * may contain anything a server script logs (upstream GHSA-7w69-58ph-rj7m)
     * @param {*} output
     * @param {*} projectId undefined = the open project
     */
    function scriptConsoleOutput(output, projectId) {
        const send = (socket) => {
            if (isSocketAdminAuthorized(socket)) {
                socket.emit(Events.IoEventTypes.SCRIPT_CONSOLE, output);
            }
        };
        try {
            if (projectId === undefined) {
                ctx.live.forEachSocketInRunning(send);
            } else {
                ctx.live.forEachSocketInProject(projectId, send);
            }
        } catch (err) {
        }
    }

    /**
     * Trasmit the scripts command to frontend (clients)
     * @param {*} command
     * @param {*} parameters
     */
    function scriptSendCommand(command) {
        try {
            ctx.live.emitToRunning(Events.IoEventTypes.SCRIPT_COMMAND, command);
        } catch (err) {
        }
    }

    return {
        updateDeviceValues: updateDeviceValues,
        sendDeviceValues: sendDeviceValues,
        sendDeviceValuesTo: sendDeviceValuesTo,
        tagPermissionForProject: tagPermissionForProject,
        getSocketReadFilter: getSocketReadFilter,
        subscriptionTagChange: subscriptionTagChange,
        updateDeviceStatus: updateDeviceStatus,
        updateAlarmsStatus: updateAlarmsStatus,
        updateAlarmsStatusOf: updateAlarmsStatusOf,
        scriptConsoleOutput: scriptConsoleOutput,
        scriptSendCommand: scriptSendCommand
    };
}

module.exports = { create };
