'use strict'
// Administrative, not a motion command - never retried, never approval-gated.
module.exports = async ctx => await ctx.device.reset()
