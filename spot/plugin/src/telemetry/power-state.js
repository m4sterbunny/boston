'use strict'
module.exports = async ctx => (await ctx.device.getState()).power_state
