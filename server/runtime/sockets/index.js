/**
 * The socket.io side of the runtime: the connection of a client (user, project room), its requests and what the
 * server sends to it. The live channel (runtime/live) keeps the project rooms.
 *
 *  users.js             the user and the permission of a socket
 *  sender.js            values, status, alarms, script output to the clients
 *  scope.js             the project a socket works on
 *  device-handlers.js   requests on the devices
 *  daq-handlers.js      request of history values
 *  general-handlers.js  the other requests
 */

'use strict';

const metrics = require('../metrics');
const usersModule = require('./users');
const senderModule = require('./sender');
const scopeModule = require('./scope');
const handlerModules = [require('./general-handlers'), require('./device-handlers'), require('./daq-handlers')];

/**
 * @param {*} ctx runtime context (see runtime/index.js)
 * @returns the functions of users, sender and scope, and onConnection(socket)
 */
function create(ctx) {
    const socketUsers = usersModule.create(ctx);
    const sender = senderModule.create(ctx, socketUsers);
    const scope = scopeModule.create(ctx, sender);
    const tools = Object.assign({}, socketUsers, sender, scope);
    const handlers = handlerModules.map(module => module.create(ctx, tools));

    /**
     * A client connected: its user, its request handlers, then the attach to the project room
     */
    async function onConnection(socket) {
        if (ctx.scale.enabled && !ctx.scale.isFront()) {
            // scaled mode: a worker serves no views (spec 021 FR-10)
            socket.disconnect(true);
            return;
        }
        ctx.logger.info(`socket.io client connected ${socket.id}`);
        socket.tagsClientSubscriptions = [];
        if (!socketUsers.authenticateSocket(socket)) {
            return;
        }

        metrics.gauge('sockets').add(1);
        socket.on('disconnect', (reason) => {
            metrics.gauge('sockets').add(-1);
            ctx.valueDispatcher && ctx.valueDispatcher.unsubscribe(socket);
            ctx.logger.info('socket.io disconnection:', socket.id, 'reason', reason);
            ctx.presence.leave(socket, socket.projectId);
        });
        handlers.forEach(register => register(socket));
        // last: not awaited, the gated handlers wait for it (live.whenAttached)
        ctx.live.attach(socket);
    }

    return Object.assign({ onConnection: onConnection }, tools);
}

module.exports = { create };
