'use strict'

const { getRuntime } = require('../lib/demo-runtime')

const DEVICE_ID = 'spot-1'

// Demo-only write path: bypasses Kernel's ActionsService/approval-vote flow
// entirely (see mdk-plugin.json's top-level description for why) and
// dispatches straight to a directly-connected device, reusing the exact same
// command handlers (spot/plugin/src/commands/*.js) the real Worker uses -
// their bounds/safety checks are unchanged, only the approval workflow is
// skipped. `permissions: ["robot:w"]` on this route (see mdk-plugin.json)
// gates who may call it; it does not touch RBAC.
module.exports = async function robotDemoCommand (req, services) {
  const { command, params } = req.body || {}
  const { device, commands } = getRuntime()
  const handler = commands[command]
  if (!handler) throw new Error('ERR_UNKNOWN_COMMAND')

  const ctx = { deviceId: DEVICE_ID, device, config: null, services: null }
  const result = await handler(ctx, params)
  return { deviceId: DEVICE_ID, ...result }
}
