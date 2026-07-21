'use strict'

const os = require('os')
const path = require('path')
const fs = require('fs')
const { getKernel, startGateway, waitForDiscovery, shutdown } = require('@tetherto/mdk')
const { startSpotWorker } = require('../spot/host')

// Real MDK Gateway + Kernel + Worker triad, replacing the old in-memory
// Gateway/KernelController classes in src/control-plane.js. RBAC roles and
// domain auto-provisioning come from mdk-prv's own auth.config.json (edited
// in this project's Phase 1 work) - nothing role-related is redeclared here.
async function startBostonGateway ({ root, port = 3210, noAuth = false, auth, spotBaseUrl } = {}) {
  root = root || path.join(os.tmpdir(), `boston-gateway-${process.pid}`)
  fs.rmSync(root, { recursive: true, force: true })

  const kernel = await getKernel({ root: path.join(root, 'kernel') })
  const worker = await startSpotWorker({
    workerId: 'spot-1',
    seedDevices: [{ id: 'spot-1', opts: { baseUrl: spotBaseUrl || process.env.SPOT_BASE_URL || 'http://127.0.0.1:4210' } }]
  })
  await kernel.registerWorker(worker.runtime.getPublicKey())
  await waitForDiscovery(kernel, { minWorkers: 1, timeoutMs: 30000 })

  const gateway = await startGateway({
    kernel,
    port,
    noAuth,
    auth,
    env: 'test',
    root: path.join(root, 'gateway'),
    tmpdir: path.join(root, 'gateway'),
    extraPluginDirs: [path.join(__dirname, '..', 'gateway-plugin')]
  })

  return {
    kernel,
    worker,
    gateway,
    port,
    stop: async () => {
      // startGateway({kernel}) pushes the gateway's own stop onto
      // kernel._cleanup, so shutdown(kernel) tears down gateway + kernel in
      // the right order; the Worker is separate and stopped explicitly.
      await shutdown(kernel)
      await worker.stop()
    }
  }
}

module.exports = { startBostonGateway }

if (require.main === module) {
  startBostonGateway({
    port: Number(process.env.PORT) || 3210,
    noAuth: process.env.NO_AUTH === 'true'
  })
    .then(({ port }) => console.log(`Boston Gateway listening on http://127.0.0.1:${port}`))
    .catch(err => { console.error(err); process.exitCode = 1 })
}
