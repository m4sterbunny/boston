'use strict'

function invalid (code) { throw new Error(code) }
module.exports = async (ctx, params) => {
  const { x, y, speed, expiresInMs } = params || {}
  if (![x, y, speed, expiresInMs].every(Number.isFinite)) invalid('ERR_INVALID_MOVE')
  if (Math.abs(x) > 10 || Math.abs(y) > 10 || speed < 0.1 || speed > 0.5 || expiresInMs < 100 || expiresInMs > 10000) invalid('ERR_INVALID_MOVE')
  // Never retry a motion write: timeout/transport loss can mean it was accepted.
  return await ctx.device.moveTo({ x, y, speed, expiresInMs })
}
