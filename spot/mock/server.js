'use strict'

const http = require('http')
const { MockRobot } = require('../../src/mock-robot')

// Standalone vendor-native firmware simulator - plain HTTP, no MDK concepts.
// Mirrors the shape spot/lib/device-client.js already speaks: GET /v1/state,
// POST /v1/move-to, /v1/stop, /v1/stand, /v1/sit. Backed by the same MockRobot
// fail-closed state machine already covered by tests/control-plane.test.js.
function createServer ({ host = '127.0.0.1', port = 4210, robot = new MockRobot() } = {}) {
  robot.setSafety({ power_state: 'ON' })
  const ticker = setInterval(() => robot.tick(100), 100)
  ticker.unref()

  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  const readBody = req => new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}) } catch { reject(new Error('ERR_INVALID_JSON')) } })
  })

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/v1/state') return send(res, 200, robot.snapshot())
      if (req.method === 'POST' && req.url === '/v1/move-to') return send(res, 200, robot.moveTo(robot.controllerId, await readBody(req)))
      if (req.method === 'POST' && req.url === '/v1/stop') { robot.stop('device_stop'); return send(res, 200, robot.snapshot()) }
      if (req.method === 'POST' && req.url === '/v1/stand') return send(res, 200, robot.stand(robot.controllerId))
      if (req.method === 'POST' && req.url === '/v1/sit') return send(res, 200, robot.sit(robot.controllerId))
      if (req.method === 'POST' && req.url === '/v1/pause') return send(res, 200, robot.pause(robot.controllerId))
      if (req.method === 'POST' && req.url === '/v1/resume') return send(res, 200, robot.resume(robot.controllerId))
      if (req.method === 'POST' && req.url === '/v1/reset') return send(res, 200, robot.reset())
      return send(res, 404, { ok: false, error: 'ERR_NOT_FOUND' })
    } catch (err) {
      return send(res, 409, { ok: false, error: err.code || err.message })
    }
  })

  server.listen(port, host)

  return {
    server,
    robot,
    exit: () => { clearInterval(ticker); server.close() }
  }
}

if (require.main === module) {
  const port = Number(process.env.MOCK_PORT) || 4210
  createServer({ port })
  console.log('Spot vendor-native mock listening on http://127.0.0.1:' + port)
}

module.exports = { createServer }
