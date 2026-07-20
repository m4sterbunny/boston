'use strict'

const base = process.env.BASE_URL || 'http://127.0.0.1:3210'
async function api (token, path, options = {}) { const response = await fetch(base + path, { ...options, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(options.headers || {}) } }); const data = await response.json(); console.log(response.status, path, data); return data }
async function main () { await api('viewer-demo', '/api/robot/state'); const action = await api('pilot-demo', '/api/actions', { method: 'POST', body: JSON.stringify({ name: 'stand', params: {} }) }); await api('approver-demo', `/api/actions/${action.id}/vote`, { method: 'POST', body: JSON.stringify({ approve: true }) }); const move = await api('pilot-demo', '/api/actions', { method: 'POST', body: JSON.stringify({ name: 'moveTo', params: { x: 2, y: 1, speed: 0.25, expiresInMs: 8000 } }) }); await api('approver-demo', `/api/actions/${move.id}/vote`, { method: 'POST', body: JSON.stringify({ approve: true }) }) }
main().catch(err => { console.error(err); process.exitCode = 1 })
