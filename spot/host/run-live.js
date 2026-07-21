'use strict'

const os = require('os')
const path = require('path')
const fs = require('fs')
const { getKernel, waitForDiscovery, shutdown } = require('@tetherto/mdk')
const { createMdkClient } = require('@tetherto/mdk-client')
const { startSpotWorker } = require('./index')
const vendorMock = require('../mock/server')

const ROOT = path.join(os.tmpdir(), `boston-spot-worker-${process.pid}`)
const MOCK_PORT = Number(process.env.MOCK_PORT) || 4210
// SPOT_BACKEND=sidecar assumes the real bosdyn-protocol mock + Python HTTP
// bridge (see ../bosdyn-mock/server.py and ../../sidecar/bridge.py) are
// already running at SPOT_BASE_URL, and skips booting the plain JS mock -
// the device-client.js contract is identical either way, so nothing else
// about this script changes.
const BACKEND = process.env.SPOT_BACKEND || 'mock'
const SPOT_BASE_URL = process.env.SPOT_BASE_URL || `http://127.0.0.1:${MOCK_PORT}`

function onceListening (mock) {
  if (mock.server.listening) return Promise.resolve()
  return new Promise(resolve => mock.server.once('listening', resolve))
}

function withTimeout (promise, timeoutMs, code) {
  let timer
  const timeout = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(code)), timeoutMs) })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// Mirrors mdk-prv's docs/guides/workers/test-a-worker.md host/run-live.js:
// proves Kernel accepts the Worker, that it reaches READY, and that telemetry
// traverses the real client -> Kernel -> Worker -> device-backend path.
async function main () {
  fs.rmSync(ROOT, { recursive: true, force: true })

  let mock, worker, kernel, client
  try {
    if (BACKEND === 'mock') {
      mock = vendorMock.createServer({ host: '127.0.0.1', port: MOCK_PORT })
      await onceListening(mock)
    }

    kernel = await getKernel({ root: ROOT })
    worker = await startSpotWorker({
      workerId: 'spot-1',
      seedDevices: [{ id: 'spot-1', opts: { baseUrl: SPOT_BASE_URL } }]
    })

    await kernel.registerWorker(worker.runtime.getPublicKey())
    const workers = await waitForDiscovery(kernel, { minWorkers: 1, timeoutMs: 30000 })
    const ready = workers.find(w => w.workerId === 'spot-1' && w.state === 'READY')
    if (!ready || !ready.deviceIds.includes('spot-1')) throw new Error('ERR_WORKER_NOT_READY')

    client = createMdkClient({ hrpc: { key: kernel.getPublicKey() } })
    await client.connect()
    const telemetry = await withTimeout(client.pullTelemetry('spot-1', 'metrics'), 8000, 'ERR_TELEMETRY_TIMEOUT')
    if (typeof telemetry.metrics?.battery_percent !== 'number') throw new Error('ERR_TELEMETRY_INVALID')

    console.log(`READY ${ready.workerId}: ${ready.deviceIds.join(', ')}`)
    console.log(`battery_percent=${telemetry.metrics.battery_percent} health=${telemetry.metrics.health} estop_clear=${telemetry.metrics.estop_clear}`)
  } finally {
    if (client) await client.close()
    if (kernel) await shutdown(kernel)
    if (worker) await worker.stop()
    if (mock) mock.exit()
  }
}

main().catch(err => { console.error(err); process.exitCode = 1 })
