'use strict'

const { getRuntime } = require('../lib/demo-runtime')
const { cancelActiveRun } = require('../lib/chat-runs')

const DEVICE_ID = 'spot-1'

// Also aborts any in-flight chat run - see robot-demo-cancel.js's comment;
// a Reset is an even more drastic state change out from under the agent.
module.exports = async function robotDemoReset (req, services) {
  cancelActiveRun()
  const { device, commands } = getRuntime()
  const result = await commands.reset({ deviceId: DEVICE_ID, device, config: null, services: null })
  return { deviceId: DEVICE_ID, ...result }
}
