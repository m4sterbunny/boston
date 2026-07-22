'use strict'

function createClient ({ baseUrl, timeoutMs = 3000 }) {
  if (!baseUrl) throw new Error('ERR_DEVICE_CONFIG: baseUrl is required')
  const call = async (path, options = {}) => {
    try {
      const response = await fetch(baseUrl + path, { ...options, signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', ...(options.headers || {}) } })
      const data = await response.json()
      if (!response.ok || data.ok === false) throw new Error(data.error || `ERR_DEVICE_CALL_FAILED: ${response.status}`)
      return data
    } catch (err) {
      if (err.name === 'TimeoutError') throw new Error('ERR_DEVICE_TIMEOUT')
      throw err
    }
  }
  return {
    getState: () => call('/v1/state'),
    moveTo: params => call('/v1/move-to', { method: 'POST', body: JSON.stringify(params) }),
    stop: () => call('/v1/stop', { method: 'POST' }),
    stand: () => call('/v1/stand', { method: 'POST' }),
    sit: () => call('/v1/sit', { method: 'POST' }),
    pause: () => call('/v1/pause', { method: 'POST' }),
    resume: () => call('/v1/resume', { method: 'POST' }),
    reset: () => call('/v1/reset', { method: 'POST' })
  }
}

module.exports = { createClient }
