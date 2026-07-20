'use strict'
module.exports = async ctx => (await ctx.device.getState()).estop_clear
