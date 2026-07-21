'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { loadPlugin } = require('@tetherto/mdk-worker')
const { createServer } = require('../spot/mock/server')
const plugin = require('../spot/plugin')

const stand = require('../spot/plugin/src/commands/stand')
const sit = require('../spot/plugin/src/commands/sit')
const stop = require('../spot/plugin/src/commands/stop')
const moveTo = require('../spot/plugin/src/commands/move-to')
const health = require('../spot/plugin/src/telemetry/health')
const estopClear = require('../spot/plugin/src/telemetry/estop-clear')
const batteryPercent = require('../spot/plugin/src/telemetry/battery-percent')

async function withMock (fn) {
  const mock = createServer({ port: 0 })
  await new Promise(resolve => mock.server.once('listening', resolve))
  const { port } = mock.server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const device = await plugin.connect({ baseUrl }, { deviceId: 'spot-1' })
    const ctx = { deviceId: 'spot-1', device, config: { baseUrl }, services: null }
    await fn(ctx, mock.robot)
  } finally {
    mock.exit()
  }
}

test('the real WorkerRuntime plugin loader accepts this contract and handler set', () => {
  const loaded = loadPlugin(plugin)
  assert.ok(loaded.handlers.telemetry.get('health'))
  assert.ok(loaded.handlers.commands.get('moveTo'))
  assert.equal(loaded.publishedContract.capabilities.commands[0].handler, undefined, 'handler paths must not leak into the published contract')
})

test('connect() rejects when the vendor-native mock is unreachable', async () => {
  await assert.rejects(() => plugin.connect({ baseUrl: 'http://127.0.0.1:1' }, { deviceId: 'spot-1' }))
})

test('connect() succeeds and telemetry handlers read live vendor state', async () => {
  await withMock(async (ctx) => {
    assert.equal(await health(ctx), 'OK')
    assert.equal(await estopClear(ctx), true)
    assert.equal(await batteryPercent(ctx), 100)
  })
})

test('moveTo is rejected while seated, then succeeds after stand', async () => {
  await withMock(async (ctx) => {
    await assert.rejects(() => moveTo(ctx, { x: 1, y: 0, speed: 0.3, expiresInMs: 2000 }), /ERR_UNSAFE_STATE/)
    await stand(ctx)
    const result = await moveTo(ctx, { x: 1, y: 0, speed: 0.3, expiresInMs: 2000 })
    assert.ok(result.active_command)
  })
})

test('moveTo validates bounded params before ever reaching the vendor mock', async () => {
  await withMock(async (ctx) => {
    await stand(ctx)
    await assert.rejects(() => moveTo(ctx, { x: 999, y: 0, speed: 0.3, expiresInMs: 2000 }), /ERR_INVALID_MOVE/)
  })
})

test('stop and sit handlers return successfully through the vendor mock', async () => {
  await withMock(async (ctx) => {
    await stand(ctx)
    await moveTo(ctx, { x: 1, y: 0, speed: 0.3, expiresInMs: 2000 })
    const stopped = await stop(ctx)
    assert.equal(stopped.active_command, null)
    const sat = await sit(ctx)
    assert.equal(sat.seated, true)
  })
})
