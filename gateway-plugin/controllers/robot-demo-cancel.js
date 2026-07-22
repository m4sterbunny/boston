'use strict'

const { getRuntime } = require('../lib/demo-runtime')

const DEVICE_ID = 'spot-1'

// "Cancel" reuses the existing stop command - no new backend primitive.
module.exports = async function robotDemoCancel (req, services) {
  const { device, commands } = getRuntime()
  const result = await commands.stop({ deviceId: DEVICE_ID, device, config: null, services: null })
  return { deviceId: DEVICE_ID, ...result }
}
