/**
 * Permission of a user on an item of the project (view, script, ...): bitmask of groups or roles (settings.userRole).
 */

'use strict';

const utils = require('./utils');

/**
 * @param {*} ctx runtime context (see runtime/index.js): settings
 */
function create(ctx) {
    /**
     *
     * @param {*} userPermission
     * @param {*} contextPermission script permission could be permission or permissionRoles
     * @param {*} type only for Role enabled and first 8 bitmask
     * @returns true/false
     */
    function checkPermissionEnabled(userPermission, contextPermission, type) {
        var admin = (userPermission === -1 || userPermission === 255) ? true : false;
        if (userPermission && userPermission.info && userPermission.info.roles) {
            if (contextPermission && contextPermission[type]) {
                return userPermission.info.roles.some(role => contextPermission[type].includes(role));
            }
        } else if (admin || !contextPermission || (contextPermission & userPermission)) {
            return true;
        }
        return false;
    }

    /**
     * for Role show/enabled or 16 bitmask (0-7 enabled / 8-15 show)
     * @param {*} userPermission
     * @param {*} contextPermission permission could be permission or permissionRoles
     * @param {*} forceUndefined return true if params are undefined/null/0
     * @param {*} onlyWithPermission return true if context.permissionRoles or context.permission are undefined/null/0
     * @returns { show: true/false, enabled: true/false }
     */
    function checkPermission(userPermission, context, forceUndefined = false, onlyWithPermission = false) {
        if (!userPermission && !context) {
            // No user and No context
            return { show: forceUndefined || !ctx.settings.secureEnabled, enabled: forceUndefined || !ctx.settings.secureEnabled };
        }
        if (userPermission === -1 || userPermission === 255 || utils.isNullOrUndefined(context)) {
            // admin
            return { show: true, enabled: true };
        }
        const contextPermission = ctx.settings.userRole ? context.permissionRoles : context.permission;
        if (onlyWithPermission && contextPermission === undefined) {
            // No context permission, should be used only to check items
            return { show: true, enabled: true };
        }
        if (ctx.settings.userRole) {
            if (userPermission && !contextPermission) {
                return { show: true, enabled: false };
            }
        } else {
            if (userPermission && !context && !contextPermission) {
                return { show: true, enabled: false };
            }
        }
        var result = { show: false, enabled : false };
        if (ctx.settings.userRole) {
            if (userPermission && userPermission.info && userPermission.info.roles) {
                let voidRole = { show: true, enabled: true };
                if (contextPermission.show && contextPermission.show.length) {
                    result.show = userPermission.info.roles.some(role => contextPermission.show.includes(role));
                    voidRole.show = false;
                }
                if (contextPermission.enabled && contextPermission.enabled.length) {
                    result.enabled = userPermission.info.roles.some(role => contextPermission.enabled.includes(role));
                    voidRole.enabled = false;
                }
                if (voidRole.show && voidRole.enabled) {
                    return voidRole;
                }
            } else {
                result.show = contextPermission && contextPermission.show && contextPermission.show.length ? false : true;
                result.enabled = contextPermission && contextPermission.enabled && contextPermission.enabled.length ? false : true;
            }
        } else {
            if (userPermission) {
                var mask = (contextPermission >> 8);
                result.show = (mask) ? mask & userPermission : 1;
                mask = (contextPermission & 255);
                result.enabled = (mask) ? mask & userPermission : 1;
            } else {
                result.show = contextPermission ? false : true;
                result.enabled = contextPermission ? false : true;
            }
        }
        return result;
    }

    return {
        checkPermissionEnabled: checkPermissionEnabled,
        checkPermission: checkPermission
    };
}

module.exports = { create };
