'use strict'

const os = require('os')
const path = require('path')
const fs = require('fs')
const { getKernel, startGateway, waitForDiscovery, shutdown } = require('@tetherto/mdk')
const { startSpotWorker } = require('../spot/host')
const spotPlugin = require('../spot/plugin')
const demoRuntime = require('../gateway-plugin/lib/demo-runtime')

const DEMO_COMMANDS = {
  moveTo: require('../spot/plugin/src/commands/move-to'),
  stand: require('../spot/plugin/src/commands/stand'),
  sit: require('../spot/plugin/src/commands/sit'),
  stop: require('../spot/plugin/src/commands/stop'),
  pause: require('../spot/plugin/src/commands/pause'),
  resume: require('../spot/plugin/src/commands/resume'),
  reset: require('../spot/plugin/src/commands/reset')
}

// Real MDK Gateway + Kernel + Worker triad, replacing the old in-memory
// Gateway/KernelController classes in src/control-plane.js. RBAC roles and
// domain auto-provisioning come from mdk-prv's own auth.config.json (edited
// in this project's Phase 1 work) - nothing role-related is redeclared here.
async function startBostonGateway ({ root, port = 3210, noAuth = false, auth, httpdOauth2, spotBaseUrl } = {}) {
  root = root || path.join(os.tmpdir(), `boston-gateway-${process.pid}`)
  fs.rmSync(root, { recursive: true, force: true })

  const resolvedSpotBaseUrl = spotBaseUrl || process.env.SPOT_BASE_URL || 'http://127.0.0.1:4210'

  const kernel = await getKernel({ root: path.join(root, 'kernel') })
  const worker = await startSpotWorker({
    workerId: 'spot-1',
    seedDevices: [{ id: 'spot-1', opts: { baseUrl: resolvedSpotBaseUrl } }]
  })
  await kernel.registerWorker(worker.runtime.getPublicKey())
  await waitForDiscovery(kernel, { minWorkers: 1, timeoutMs: 30000 })

  // Demo-only write path (gateway-plugin's robot.demo.* routes): a second,
  // independent device connection dedicated to bypassing Kernel/ActionsService
  // entirely - exactly what tests/spot-plugin.test.js already does directly.
  // See gateway-plugin/mdk-plugin.json's top-level description for why this
  // is deliberately separate from the real approval-gated write path.
  const demoDevice = await spotPlugin.connect({ baseUrl: resolvedSpotBaseUrl }, { deviceId: 'spot-1' })
  demoRuntime.setRuntime({ device: demoDevice, commands: DEMO_COMMANDS })

  const gateway = await startGateway({
    kernel,
    port,
    noAuth,
    auth,
    // Real Google/Microsoft OAuth2 config (see docs/guides/gateway/run.md
    // and startGateway()'s own opts.httpdOauth2 doc comment - NOT nested
    // under `auth`, that's a stale example in that doc). startBostonGateway
    // wipes `root` before every start (see above), so unlike a normal
    // long-lived startGateway() caller, real credentials must be passed
    // here on every invocation rather than hand-edited into the generated
    // httpd-oauth2.config.json once - that file never survives a restart
    // in this project's harness.
    httpdOauth2,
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

// Real Google OAuth needs a client id/secret from Google Cloud Console
// (redirect URI must be exactly http://127.0.0.1:<port>/oauth/google/callback)
// plus GOOGLE_OAUTH_CALLBACK_UI pointed at the dashboard dev server
// (http://localhost:3030). Omit GOOGLE_OAUTH_CLIENT_ID and the Gateway falls
// back to the vendored httpd-oauth2.config.json.example's placeholder
// credentials, same as before this option existed.
function httpdOauth2FromEnv (port) {
  if (!process.env.GOOGLE_OAUTH_CLIENT_ID) return undefined
  return {
    h0: {
      method: 'google',
      credentials: {
        client: {
          id: process.env.GOOGLE_OAUTH_CLIENT_ID,
          secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET
        }
      },
      callbackUri: process.env.GOOGLE_OAUTH_CALLBACK_URI || `http://127.0.0.1:${port}/oauth/google/callback`,
      callbackUriUI: process.env.GOOGLE_OAUTH_CALLBACK_UI || 'http://localhost:3030'
    }
  }
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3210
  startBostonGateway({
    port,
    noAuth: process.env.NO_AUTH === 'true',
    httpdOauth2: httpdOauth2FromEnv(port)
  })
    .then(({ port: boundPort }) => console.log(`Boston Gateway listening on http://127.0.0.1:${boundPort}`))
    .catch(err => { console.error(err); process.exitCode = 1 })
}
