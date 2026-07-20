'use strict'
module.exports = async ctx => (await ctx.device.getState()).telemetry_age_ms
