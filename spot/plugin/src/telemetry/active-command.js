'use strict'
module.exports = async ctx => (await ctx.device.getState()).active_command
