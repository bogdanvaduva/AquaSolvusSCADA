/**
 * Socket requests on the devices: status, values, property, browse, tags, subscription, enable.
 */

'use strict';

const Events = require('../events');

/**
 * @param {*} ctx runtime context (see runtime/index.js)
 * @param {*} tools the functions of ./users, ./sender and ./scope
 * @returns register(socket)
 */
function create(ctx, tools) {
    const { isSocketAdminAuthorized, isSocketWriteAuthorized, getSocketPermission, getSocketReadFilter } = tools;
    const { requireScope, requireOpenProject, tagPermissionOf } = tools;

    return function register(socket) {
        // client ask device status
        socket.on(Events.IoEventTypes.DEVICE_STATUS, async (message) => {
            const scope = await requireScope(socket, Events.IoEventTypes.DEVICE_STATUS);
            if (!scope) {
                return;
            }
            if (message === 'get') {
                var adevs = scope.devices.getDevicesStatus();
                for (var id in adevs) {
                    socket.emit(Events.IoEventTypes.DEVICE_STATUS, { id: id, status: adevs[id] });
                }
            } else {
                ctx.logger.warn(`${Events.IoEventTypes.DEVICE_STATUS}: rejected client status update from ${socket.userId || 'guest'}`);
            }
        });
        // client ask device property
        socket.on(Events.IoEventTypes.DEVICE_PROPERTY, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.DEVICE_PROPERTY))) {
                return;
            }
            try {
                if (!isSocketAdminAuthorized(socket)) {
                    ctx.logger.warn(`${Events.IoEventTypes.DEVICE_PROPERTY}: unauthorized request from ${socket.userId || 'guest'}`);
                    return;
                }
                if (message && message.endpoint && message.type) {
                    ctx.devicesNow().getSupportedProperty(message.endpoint, message.type).then(result => {
                        message.result = result;
                        socket.emit(Events.IoEventTypes.DEVICE_PROPERTY, message);
                    }).catch(function (err) {
                        ctx.logger.error(`${Events.IoEventTypes.DEVICE_PROPERTY}: ${err}`);
                        message.error = err;
                        socket.emit(Events.IoEventTypes.DEVICE_PROPERTY, message);
                    });
                } else {
                    ctx.logger.error(`${Events.IoEventTypes.DEVICE_PROPERTY}: wrong message`);
                    message = message || {};
                    message.error = 'wrong message';
                    socket.emit(Events.IoEventTypes.DEVICE_PROPERTY, message);
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_PROPERTY}: ${err}`);
            }
        });
        // client ask device values
        socket.on(Events.IoEventTypes.DEVICE_VALUES, async (message) => {
            const scope = await requireScope(socket, Events.IoEventTypes.DEVICE_VALUES);
            if (!scope) {
                if (message && message.cmd === 'set' && message.var) {
                    socket.emit(Events.IoEventTypes.DEVICE_VALUES, { cmd: 'set-unauthorized', var: message.var });
                }
                return;
            }
            try {
                if (message === 'get' || message?.cmd === 'get') {
                    var adevs = scope.devices.getDevicesValues();
                    for (var id in adevs) {
                        scope.sendValues({ id: id, values: adevs[id] || {}, force: true });
                    }
                } else if (message.cmd === 'set' && message.var) {
                    if (!isSocketWriteAuthorized(socket)) {
                        ctx.logger.warn(`${Events.IoEventTypes.DEVICE_VALUES}: unauthorized write attempt from ${socket.userId || 'guest'}`);
                        socket.emit(Events.IoEventTypes.DEVICE_VALUES, { cmd: 'set-unauthorized', var: message.var });
                        return;
                    }
                    const tp = scope.tagPermission || ctx.tagPermission;
                    if (tp.isActive() && !tp.canWrite(getSocketPermission(socket), message.var.id)) {
                        ctx.logger.warn(`${Events.IoEventTypes.DEVICE_VALUES}: tag write not authorized '${message.var.id}' from ${socket.userId || 'guest'}`);
                        socket.emit(Events.IoEventTypes.DEVICE_VALUES, { cmd: 'set-unauthorized', var: message.var, unauthorized: { write: [message.var.id] } });
                        return;
                    }
                    // permission already checked: no user context, to not propagate it to the driver timers/events
                    scope.devices.setDeviceValue(message.var.source, message.var.id, message.var.value, message.fnc);
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_VALUES}: ${err}`);
            }
        });
        // client ask device browse
        socket.on(Events.IoEventTypes.DEVICE_BROWSE, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.DEVICE_BROWSE))) {
                return;
            }
            try {
                if (!isSocketAdminAuthorized(socket)) {
                    ctx.logger.warn(`${Events.IoEventTypes.DEVICE_BROWSE}: unauthorized request from ${socket.userId || 'guest'}`);
                    return;
                }
                if (message) {
                    if (message.device) {
                        ctx.devicesNow().browseDevice(message.device, message.node, function (nodes) {
                            socket.emit(Events.IoEventTypes.DEVICE_BROWSE, nodes);
                        }).then(result => {
                            message.result = result;
                            socket.emit(Events.IoEventTypes.DEVICE_BROWSE, message);
                        }).catch(function (err) {
                            ctx.logger.error(`${Events.IoEventTypes.DEVICE_BROWSE}: ${err}`);
                            message.error = err;
                            socket.emit(Events.IoEventTypes.DEVICE_BROWSE, message);
                        });
                    }
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_BROWSE}: ${err}`);
            }
        });
        socket.on(Events.IoEventTypes.DEVICE_BROWSE_FOR_DEVICES, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.DEVICE_BROWSE_FOR_DEVICES))) {
                return;
            }
            if (!isSocketAdminAuthorized(socket)) {
                ctx.logger.warn(`${Events.IoEventTypes.DEVICE_BROWSE_FOR_DEVICES}: unauthorized request from ${socket.userId || 'guest'}`);
                return;
            }
            if (!message || !message.device) {
                return;
            }
            ctx.devicesNow().browseForDevices(message.device, message.node).then(result => {
                socket.emit(Events.IoEventTypes.DEVICE_BROWSE_FOR_DEVICES, { ...message, result });
            }).catch(error => {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_BROWSE_FOR_DEVICES}: ${error}`);
                socket.emit(Events.IoEventTypes.DEVICE_BROWSE_FOR_DEVICES, { ...message, error: error.message || error });
            });
        });
        // client ask device node attribute
        socket.on(Events.IoEventTypes.DEVICE_NODE_ATTRIBUTE, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.DEVICE_NODE_ATTRIBUTE))) {
                return;
            }
            try {
                if (!isSocketAdminAuthorized(socket)) {
                    ctx.logger.warn(`${Events.IoEventTypes.DEVICE_NODE_ATTRIBUTE}: unauthorized request from ${socket.userId || 'guest'}`);
                    return;
                }
                if (message) {
                    if (message.device) {
                        ctx.devicesNow().readNodeAttribute(message.device, message.node).then(result => {
                            socket.emit(Events.IoEventTypes.DEVICE_NODE_ATTRIBUTE, message);
                        }).catch(function (err) {
                            ctx.logger.error(`${Events.IoEventTypes.DEVICE_NODE_ATTRIBUTE}: ${err}`);
                            message.error = err;
                            socket.emit(Events.IoEventTypes.DEVICE_NODE_ATTRIBUTE, message);
                        });
                    }
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_NODE_ATTRIBUTE}: ${err}`);
            }
        });
        // client ask device webapi request and return result
        socket.on(Events.IoEventTypes.DEVICE_WEBAPI_REQUEST, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.DEVICE_WEBAPI_REQUEST))) {
                return;
            }
            try {
                if (!isSocketAdminAuthorized(socket)) {
                    ctx.logger.warn(`${Events.IoEventTypes.DEVICE_WEBAPI_REQUEST}: unauthorized request from ${socket.userId || 'guest'}`);
                    return;
                }
                if (message && message.property) {
                    ctx.devicesNow().getRequestResult(message.property).then(result => {
                        message.result = result;
                        socket.emit(Events.IoEventTypes.DEVICE_WEBAPI_REQUEST, message);
                    }).catch(function (err) {
                        ctx.logger.error(`${Events.IoEventTypes.DEVICE_WEBAPI_REQUEST}: ${err}`);
                        message.error = err;
                        socket.emit(Events.IoEventTypes.DEVICE_WEBAPI_REQUEST, message);
                    });
                } else {
                    ctx.logger.error(`${Events.IoEventTypes.DEVICE_WEBAPI_REQUEST}: wrong message`);
                    message = message || {};
                    message.error = 'wrong message';
                    socket.emit(Events.IoEventTypes.DEVICE_WEBAPI_REQUEST, message);
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_WEBAPI_REQUEST}: ${err}`);
            }
        });
        // client ask device tags configurtions, used for connections that load tags dinamically (webapi)
        socket.on(Events.IoEventTypes.DEVICE_TAGS_REQUEST, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.DEVICE_TAGS_REQUEST))) {
                return;
            }
            try {
                if (!isSocketAdminAuthorized(socket)) {
                    ctx.logger.warn(`${Events.IoEventTypes.DEVICE_TAGS_REQUEST}: unauthorized request from ${socket.userId || 'guest'}`);
                    return;
                }
                if (message && message.deviceId) {
                    ctx.devicesNow().getDeviceTagsResult(message.deviceId).then(result => {
                        message.result = result;
                        socket.emit(Events.IoEventTypes.DEVICE_TAGS_REQUEST, message);
                    }).catch(function (err) {
                        ctx.logger.error(`${Events.IoEventTypes.DEVICE_TAGS_REQUEST}: ${err}`);
                        message.error = err;
                        socket.emit(Events.IoEventTypes.DEVICE_TAGS_REQUEST, message);
                    });
                } else {
                    ctx.logger.error(`${Events.IoEventTypes.DEVICE_TAGS_REQUEST}: wrong message`);
                    message.error = 'wrong message';
                    socket.emit(Events.IoEventTypes.DEVICE_TAGS_REQUEST, message);
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_TAGS_REQUEST}: ${err}`);
            }
        });
        socket.on(Events.IoEventTypes.DEVICE_TAGS_SUBSCRIBE, async (message) => {
            try {
                // Never trust the client payload: a non-array value would make
                // the broadcast loop below throw on .includes() and abort the
                // delivery for every other socket (see updateDeviceValues).
                const tagsId = message && message.tagsId;
                socket.tagsClientSubscriptions = Array.isArray(tagsId)
                    ? tagsId.filter(id => typeof id === 'string')
                    : [];
                ctx.valueDispatcher && ctx.valueDispatcher.subscribe(socket, socket.tagsClientSubscriptions);
                // tag read permission: checked here, once for the subscription, the broadcast uses the result
                socket.tagsReadFilter = null;
                const tp = tagPermissionOf(socket);
                if (tp.isActive()) {
                    const readFilter = getSocketReadFilter(socket, tp);
                    // inform the client about the subscribed tags not authorized (their values are not sent)
                    const deniedRead = readFilter.denied.size
                        ? socket.tagsClientSubscriptions.filter(id => readFilter.denied.has(id))
                        : [];
                    if (deniedRead.length) {
                        socket.emit(Events.IoEventTypes.DEVICE_VALUES, { cmd: 'unauthorized', unauthorized: { read: deniedRead } });
                    }
                }
                if (message && message.sendLastValue) {
                    // the subscription is kept, the values only for a socket of the running project
                    const scope = await requireScope(socket, Events.IoEventTypes.DEVICE_TAGS_SUBSCRIBE);
                    if (!scope) {
                        return;
                    }
                    var adevs = scope.devices.getDevicesValues();
                    for (var id in adevs) {
                        scope.sendValues({ id: id, values: adevs[id] || {}, force: true });
                    }
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_TAGS_SUBSCRIBE}: ${err}`);
            }
        });
        socket.on(Events.IoEventTypes.DEVICE_TAGS_UNSUBSCRIBE, (message) => {
            try {
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_TAGS_UNSUBSCRIBE}: ${err}`);
            }
        });
        socket.on(Events.IoEventTypes.DEVICE_ENABLE, async (message) => {
            if (!(await requireOpenProject(socket, Events.IoEventTypes.DEVICE_ENABLE))) {
                return;
            }
            try {
                if (!isSocketWriteAuthorized(socket)) {
                    ctx.logger.warn(`${Events.IoEventTypes.DEVICE_ENABLE}: unauthorized enable attempt from ${socket.userId || 'guest'}`);
                    return;
                }
                // device permission: checked here with the socket user (no user context, to not propagate it to the driver)
                const device = ctx.tagPermission.isActive() ? ctx.project.getDevice(message.deviceName) : null;
                if (device && !ctx.tagPermission.checkDevice(getSocketPermission(socket), device.id).write) {
                    ctx.logger.warn(`${Events.IoEventTypes.DEVICE_ENABLE}: device '${message.deviceName}' not authorized for ${socket.userId || 'guest'}`);
                    return;
                }
                ctx.devicesNow().enableDevice(message.deviceName, message.enable);
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DEVICE_ENABLE}: ${err}`);
            }
        });
    };
}

module.exports = { create };
