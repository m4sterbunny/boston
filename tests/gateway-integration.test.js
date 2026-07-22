'use strict'

const test = require('node:test')
const { after } = test
const assert = require('node:assert/strict')
const { startBostonGateway } = require('../gateway/host')
const vendorMock = require('../spot/mock/server')

// Kernel/Gateway/hyperswarm leave sockets open that node:test won't wait out
// forever; each test file runs in its own subprocess, so forcing an exit once
// this file's tests settle is safe and doesn't affect other files. Must defer
// by one tick (setImmediate) rather than exiting synchronously here: node:test
// finalizes pass/fail state and process.exitCode in its own process.on('exit')
// listener, which only runs during an exit already in progress - an immediate
// process.exit(0) races ahead of that listener and silently reports every
// test as passing regardless of what actually happened. Verified empirically:
// synchronous process.exit(0) prints "pass 1/fail 0" and exits 0 even for a
// deliberately failing assertion; deferring via setImmediate correctly prints
// the failure and exits 1.
after(() => { setImmediate(() => process.exit(process.exitCode ?? 0)) })

async function api (baseUrl, token, path, options = {}) {
  const res = await fetch(baseUrl + path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(options.headers || {})
    }
  })
  const body = await res.json().catch(() => null)
  return { status: res.status, body }
}

async function mintToken (gateway, email) {
  gateway.authLib._auth.addHandlers({ google: () => ({ email }) })
  return gateway.auth_a0.authCallbackHandler('google', { ip: '127.0.0.1' })
}

test('RBAC-gated read + write-permission gate work through the real Gateway/Kernel/Worker', async (t) => {
  const mock = vendorMock.createServer({ host: '127.0.0.1', port: 0 })
  await new Promise(resolve => mock.server.once('listening', resolve))
  const { port: mockPort } = mock.server.address()

  const { gateway, port, stop } = await startBostonGateway({
    port: 3299,
    noAuth: false,
    spotBaseUrl: `http://127.0.0.1:${mockPort}`
  })
  const baseUrl = `http://127.0.0.1:${port}`

  t.after(async () => { await stop(); mock.exit() })

  const adminToken = await mintToken(gateway, gateway.auth_a0.conf.superAdmin)

  const viewerEmail = 'viewer@tether.io'
  const pilotEmail = 'pilot@tether.io'
  await api(baseUrl, adminToken, '/auth/users', { method: 'POST', body: JSON.stringify({ data: { email: viewerEmail, role: 'robot_viewer' } }) })
  await api(baseUrl, adminToken, '/auth/users', { method: 'POST', body: JSON.stringify({ data: { email: pilotEmail, role: 'robot_pilot' } }) })

  const viewerToken = await mintToken(gateway, viewerEmail)
  const pilotToken = await mintToken(gateway, pilotEmail)

  // Any authenticated caller (any provisioned role) can read - matches the
  // real site-hashrate plugin's convention of auth:true with no permissions
  // array (see gateway-plugin/mdk-plugin.json for why).
  const state = await api(baseUrl, viewerToken, '/api/robot/state')
  assert.equal(state.status, 200, 'viewer can read robot state')
  assert.equal(state.body.deviceId, 'spot-1')

  const anonState = await api(baseUrl, null, '/api/robot/state')
  assert.equal(anonState.status, 401, 'unauthenticated callers are rejected')

  // robot_viewer has no actions:w, so Kernel's write-permission gate
  // (AuthLib.getTokenPerms().write) rejects the submission before it ever
  // reaches the Worker's approval-vote machinery.
  const viewerSubmit = await api(baseUrl, viewerToken, '/auth/actions/voting', {
    method: 'POST', body: JSON.stringify({ query: {}, action: 'stand', params: [] })
  })
  assert.equal(viewerSubmit.status, 400, 'viewer cannot submit a motion action')
  assert.equal(viewerSubmit.body?.message, 'ERR_WRITE_PERM_REQUIRED')

  // robot_pilot has actions:w + robot:w, so the same gate passes for them.
  //
  // NOT covered by this test (documented gap, not silently assumed working):
  // actually dispatching the approved action end-to-end. Gateway's
  // /auth/actions/* routes go through the legacy dataProxy/net_r0 RPC bridge
  // (backend/core/gateway/workers/lib/data.proxy.js), which is always in
  // "RPC mode" (ctx.isRpcMode defaults true and startGateway() has no option
  // to disable it) and expects a real hp-svc-facs-net listener on the Kernel
  // side, configured via common.json's `orks`/`kernels` map - a different,
  // heavier piece of infrastructure than the lightweight getKernel()/
  // WorkerRuntime path Phases 2-3 use, and not something docs/guides/
  // workers/test-a-worker.md or mdk-plugin-e2e cover. The Worker-side half of
  // this (ActionsService whitelisting moveTo/stand/sit/stop, reqVotes: 1) is
  // real and already verified directly against WORKER_WRITE_ACTION requests
  // in spot/host/index.js; wiring the Kernel-side legacy net-RPC listener so
  // a real vote actually dispatches is follow-up work, not yet done here.
  const pilotSubmit = await api(baseUrl, pilotToken, '/auth/actions/voting', {
    method: 'POST', body: JSON.stringify({ query: {}, action: 'stand', params: [] })
  })
  assert.notEqual(pilotSubmit.status, 400, 'pilot passes the write-permission gate the viewer failed')

  // Demo-only write path (gateway-plugin's robot.demo.* routes): unlike the
  // real /auth/actions/* surface above, these actually reach the mock robot -
  // this is the first test in the repo proving a Gateway-originated write
  // moves the robot, since the real approval bridge silently no-ops (see the
  // long comment above and HANDOFF.md's documented gap).
  const viewerCommand = await api(baseUrl, viewerToken, '/api/robot/demo/command', {
    method: 'POST', body: JSON.stringify({ command: 'stand' })
  })
  assert.equal(viewerCommand.status, 401, 'viewer lacks robot:w, so the demo dispatch route rejects them')

  const stand = await api(baseUrl, pilotToken, '/api/robot/demo/command', {
    method: 'POST', body: JSON.stringify({ command: 'stand' })
  })
  assert.equal(stand.status, 200, 'pilot can stand the robot through the demo dispatch route')
  assert.equal(stand.body.seated, false)

  const moveTo = await api(baseUrl, pilotToken, '/api/robot/demo/command', {
    method: 'POST',
    body: JSON.stringify({ command: 'moveTo', params: { x: 2, y: 0, speed: 0.5, expiresInMs: 5000 } })
  })
  assert.equal(moveTo.status, 200)
  assert.ok(moveTo.body.active_command, 'the mock robot actually has an active command now')

  await new Promise(resolve => setTimeout(resolve, 500))
  const paused = await api(baseUrl, pilotToken, '/api/robot/demo/pause', { method: 'POST' })
  assert.equal(paused.status, 200)
  assert.equal(paused.body.paused, true)
  const stillMoving = paused.body.pose.x
  await new Promise(resolve => setTimeout(resolve, 300))
  const stateWhilePaused = await api(baseUrl, pilotToken, '/api/robot/state')
  assert.equal(stateWhilePaused.body.pose.x, stillMoving, 'pose does not advance while paused')

  const resumed = await api(baseUrl, pilotToken, '/api/robot/demo/resume', { method: 'POST' })
  assert.equal(resumed.status, 200)
  assert.equal(resumed.body.paused, false)

  const cancelled = await api(baseUrl, pilotToken, '/api/robot/demo/cancel', { method: 'POST' })
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.body.active_command, null, 'cancel stops the in-flight command')

  const reset = await api(baseUrl, pilotToken, '/api/robot/demo/reset', { method: 'POST' })
  assert.equal(reset.status, 200)
  assert.deepEqual(reset.body.pose, { x: 0, y: 0, heading: 0 }, 'reset returns the robot to its ready-to-drive default')
})
