'use strict'

const { WorkerRuntime } = require('@tetherto/mdk-worker')
const { ActionsService } = require('@tetherto/mdk')
const plugin = require('../plugin')

// Every motion command requires exactly one approver vote - matches the
// original in-memory Gateway's pilot-submits/approver-votes model, now
// declared to the real Kernel action-approver flow instead of a hand-rolled
// one. See mdk-prv's backend/core/mdk/lib/services/actions.service.js.
const APPROVAL_REQUIRED_ACTIONS = [
  ['moveTo', 1],
  ['stand', 1],
  ['sit', 1],
  ['stop', 1]
]

// Modeled on mdk-prv's examples/backend/demo-worker-caller and
// docs/guides/workers/test-a-worker.md. This is the real WorkerRuntime host -
// the only thing that changes to point at a different backend (vendor mock,
// bosdyn-protocol mock, or eventually real hardware) is each device's config.
async function startSpotWorker ({ workerId = 'spot-1', kernelTopic = null, seedDevices } = {}) {
  const devices = (seedDevices || []).map(d => ({ deviceId: d.id, config: d.opts }))

  const actions = new ActionsService({
    listDevices: () => devices.map(d => ({ id: d.deviceId, tags: [] })),
    // Per-device write validation beyond "does it exist": the actual safety
    // gate (lease, e-stop, power, bounds) lives in the command handlers
    // themselves (spot/plugin/src/commands/*.js) and re-runs at dispatch
    // time, exactly as it did in the original in-memory Gateway.
    validateWriteAction: async () => {}
  })
  actions.whitelistActions(APPROVAL_REQUIRED_ACTIONS)

  const runtime = new WorkerRuntime(plugin, { workerId, kernelTopic, devices, services: { actions } })
  await runtime.start()

  return { runtime, stop: () => runtime.stop() }
}

module.exports = { startSpotWorker }
