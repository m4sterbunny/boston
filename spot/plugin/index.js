'use strict'

const { createClient } = require('../lib/device-client')

// Standard MDK Worker Plugin shape. WorkerRuntime creates one device context
// from connect() and resolves every handler declared in ../mdk-contract.json.
module.exports = {
  contract: require('../mdk-contract.json'),
  dir: __dirname,
  connect: async (config) => {
    const device = createClient(config)
    await device.getState() // Keep unreachable devices offline at WorkerRuntime startup.
    return device
  }
}
