'use strict'

// Module-scoped singleton bridging the demo-only Gateway routes to a
// directly-connected Spot device. Gateway's plugin system has no manifest
// extension point to inject a custom service (see
// mdk-prv/backend/core/gateway/workers/http.node.wrk.js:76-101 - the
// `_pluginServices` object every controller receives is a fixed 4-getter
// object with no per-plugin override), so gateway/host.js sets this once at
// startup and demo controllers require() it directly instead.
let runtime = null

function setRuntime (next) { runtime = next }

function getRuntime () {
  if (!runtime) throw new Error('ERR_DEMO_RUNTIME_UNAVAILABLE')
  return runtime
}

module.exports = { setRuntime, getRuntime }
