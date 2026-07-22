'use strict'

const { getRuntime } = require('../lib/demo-runtime')

const DEVICE_ID = 'spot-1'

module.exports = async function robotDemoPause (req, services) {
  const { device, commands } = getRuntime()
  const result = await commands.pause({ deviceId: DEVICE_ID, device, config: null, services: null })
  return { deviceId: DEVICE_ID, ...result }
}
