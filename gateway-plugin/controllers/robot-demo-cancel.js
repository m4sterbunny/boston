'use strict'

const { getRuntime } = require('../lib/demo-runtime')
const { cancelActiveRun } = require('../lib/chat-runs')

const DEVICE_ID = 'spot-1'

// "Cancel" reuses the existing stop command - no new backend primitive. Also
// aborts any in-flight chat run: an operator hitting Cancel is taking over,
// and the agent shouldn't keep issuing tool calls against a robot state it
// no longer controls (see chat-runs.js's cancelActiveRun).
module.exports = async function robotDemoCancel (req, services) {
  cancelActiveRun()
  const { device, commands } = getRuntime()
  const result = await commands.stop({ deviceId: DEVICE_ID, device, config: null, services: null })
  return { deviceId: DEVICE_ID, ...result }
}
