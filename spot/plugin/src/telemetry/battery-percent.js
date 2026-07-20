'use strict'
module.exports = async ctx => (await ctx.device.getState()).battery_percent
