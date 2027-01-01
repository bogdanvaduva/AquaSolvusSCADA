/**
 * Socket request of the history (DAQ) values: one result, or chunks of time.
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
    const { getSocketPermission, requireScope } = tools;

    return function register(socket) {
        // client query DAQ values
        socket.on(Events.IoEventTypes.DAQ_QUERY, async (msg) => {
            const scope = await requireScope(socket, Events.IoEventTypes.DAQ_QUERY);
            if (!scope) {
                socket.emit(Events.IoEventTypes.DAQ_ERROR, { gid: msg && msg.gid, error: 'unauthorized' });
                return;
            }
            try {
                if (msg && Array.isArray(msg.sids) && msg.sids.length) {
                    // Not authorized tags are returned empty (no error, to keep the UI stable)
                    // (only if tag permission is configured, otherwise null and as before)
                    const tp = scope.tagPermission || ctx.tagPermission;
                    const deniedSids = tp.isActive()
                        ? tp.getDeniedRead(getSocketPermission(socket), msg.sids)
                        : null;
                    const unauthorizedSids = deniedSids?.size ? deniedSids : null;
                    const TIME_CHUNK_SIZE = 6 * 60 * 60 * 1000;
                    const MAX_TIME_CHUNKS = 744; // Maximum query range: 186 days
                    const MAX_SIDS = 100;
                    if (msg.sids.length > MAX_SIDS) {
                        socket.emit(Events.IoEventTypes.DAQ_ERROR, {
                            gid: msg.gid,
                            error: `Invalid DAQ query (maximum ${MAX_SIDS} tags)`
                        });
                        return;
                    }
                    if (!Number.isFinite(msg.from) || !Number.isFinite(msg.to) || msg.from >= msg.to ||
                        msg.to - msg.from > TIME_CHUNK_SIZE * MAX_TIME_CHUNKS) {
                        socket.emit(Events.IoEventTypes.DAQ_ERROR, {
                            gid: msg.gid,
                            error: 'Invalid DAQ time range (maximum range is 186 days)'
                        });
                        return;
                    }
                    const readTag = (sid, from, to) => unauthorizedSids?.has(sid) ? Promise.resolve([]) : scope.daqStorage.getNodeValues(sid, from, to);
                    if (!msg.chunked) {
                        // One result: read a tag and a time chunk at a time, up to the maximum of values
                        // held in memory (settings.daqMaxPoints), as GET /api/daq does
                        const SINGLE_READ_CHUNK_SIZE = 7 * 24 * 60 * 60 * 1000;
                        const readChunks = utils.chunkTimeRange(msg.from, msg.to, SINGLE_READ_CHUNK_SIZE);
                        const maxPoints = utils.getDaqMaxPoints(ctx.settings);
                        const processSingle = async () => {
                            try {
                                const values = [];
                                let points = 0;
                                for (const sid of msg.sids) {
                                    let tagValues = null;
                                    for (let chunkIndex = 0; chunkIndex < readChunks.length; chunkIndex++) {
                                        const chunk = readChunks[chunkIndex];
                                        // the ranges are inclusive: 1 ms later, a value on a boundary is not read twice
                                        const chunkValues = await readTag(sid, chunkIndex ? chunk.start + 1 : chunk.start, chunk.end);
                                        points += chunkValues?.length || 0;
                                        if (points > maxPoints) {
                                            socket.emit(Events.IoEventTypes.DAQ_ERROR, {
                                                gid: msg.gid,
                                                error: `DAQ query exceeds the maximum of ${maxPoints} values, reduce the time range or the number of tags`
                                            });
                                            return;
                                        }
                                        if (readChunks.length === 1) {
                                            tagValues = chunkValues;
                                        } else {
                                            tagValues = tagValues || [];
                                            for (const value of Array.isArray(chunkValues) ? chunkValues : []) {
                                                tagValues.push(value);
                                            }
                                        }
                                    }
                                    values.push(tagValues);
                                }
                                const daqResult = { gid: msg.gid, result: values, chunk: { index: 1, of: 1 } };
                                if (unauthorizedSids) {
                                    daqResult.unauthorized = { read: Array.from(unauthorizedSids) };
                                }
                                socket.emit(Events.IoEventTypes.DAQ_RESULT, daqResult);
                            } catch (error) {
                                ctx.logger.error(`${Events.IoEventTypes.DAQ_QUERY}: ${error.stack || error}`);
                                socket.emit(Events.IoEventTypes.DAQ_ERROR, { gid: msg.gid, error });
                            }
                        };
                        processSingle();
                        return;
                    }
                    const timeChunks = utils.chunkTimeRange(msg.from, msg.to, TIME_CHUNK_SIZE);
                    const processChunks = async () => {
                        var counter = 1;
                        for (const chunk of timeChunks) {
                            try {
                                const values = await Promise.all(msg.sids.map(sid => readTag(sid, chunk.start, chunk.end)));
                                const daqResult = {
                                    gid: msg.gid,
                                    result: values,
                                    chunk: {
                                        index: counter++,
                                        of: timeChunks.length
                                    }
                                };
                                if (unauthorizedSids) {
                                    daqResult.unauthorized = { read: Array.from(unauthorizedSids) };
                                }
                                socket.emit(Events.IoEventTypes.DAQ_RESULT, daqResult);
                            } catch (error) {
                                ctx.logger.error(`${Events.IoEventTypes.DAQ_QUERY}: ${error.stack || error}`);
                                socket.emit(Events.IoEventTypes.DAQ_ERROR, { gid: msg.gid, error });
                                return;
                            }
                        }
                    }
                    processChunks();
                }
            } catch (err) {
                ctx.logger.error(`${Events.IoEventTypes.DAQ_QUERY}: ${err}`);
                socket.emit(Events.IoEventTypes.DAQ_ERROR, {
                    gid: msg && msg.gid,
                    error: err && err.message ? err.message : String(err)
                });
            }
        });
    };
}

module.exports = { create };
