'use strict'
module.exports = async ctx => (await ctx.device.getState()).lease_valid
