'use strict'

const http = require('http'); const fs = require('fs'); const path = require('path')
const { MockRobot } = require('./mock-robot'); const { Gateway, KernelController } = require('./control-plane')

const robot = new MockRobot(); const kernel = new KernelController(robot); const gateway = new Gateway({ kernel })
const tokens = { 'viewer-demo': 'robot_viewer', 'pilot-demo': 'robot_pilot', 'approver-demo': 'robot_approver' }
const dashboard = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'))

function reply (res, status, body, contentType = 'application/json') { res.writeHead(status, { 'content-type': contentType }); res.end(contentType === 'application/json' ? JSON.stringify(body) : body) }
function roleFor (req) { const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); return tokens[token] }
function body (req) { return new Promise((resolve, reject) => { let raw = ''; req.on('data', c => { raw += c }); req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}) } catch { reject(new Error('Invalid JSON')) } }) }) }

const server = http.createServer(async (req, res) => {
  const role = roleFor(req)
  try {
    if (req.method === 'GET' && req.url === '/') return reply(res, 200, dashboard, 'text/html; charset=utf-8')
    if (!role) return reply(res, 401, { error: 'ERR_UNAUTHENTICATED' })
    if (req.method === 'GET' && req.url === '/api/robot/state') return reply(res, 200, gateway.state(role))
    if (req.method === 'GET' && req.url === '/api/actions') return reply(res, 200, gateway.list(role))
    if (req.method === 'POST' && req.url === '/api/actions') return reply(res, 201, gateway.submit(role, await body(req)))
    const vote = req.url.match(/^\/api\/actions\/([^/]+)\/vote$/)
    if (req.method === 'POST' && vote) { const data = await body(req); return reply(res, 200, gateway.vote(role, vote[1], data.approve === true)) }
    return reply(res, 404, { error: 'ERR_NOT_FOUND' })
  } catch (err) { return reply(res, err.code === 'ERR_FORBIDDEN' ? 403 : 409, { error: err.code || 'ERR_BAD_REQUEST', message: err.message }) }
})

if (require.main === module) { robot.setSafety({ power_state: 'ON' }); setInterval(() => robot.tick(100), 100).unref(); server.listen(process.env.PORT || 3210, () => console.log('Boston mock Gateway listening on http://127.0.0.1:' + (process.env.PORT || 3210))) }
module.exports = { server, robot, kernel, gateway }
