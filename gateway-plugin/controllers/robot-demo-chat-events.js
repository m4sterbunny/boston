'use strict'

const { getEventsSince } = require('../lib/chat-runs')

module.exports = async function robotDemoChatEvents (req, services) {
  const { runId } = req.params
  const since = Number(req.query && req.query.since) || 0
  return getEventsSince(runId, since)
}
