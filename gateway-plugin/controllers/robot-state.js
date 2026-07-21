'use strict'

const DEVICE_ID = 'spot-1'

// The route layer only reads; robot:r gates it (see mdk-plugin.json). Motion
// submission/approval goes through MDK's built-in /auth/actions surface,
// gated by actions:w + robot:w from the roles added in mdk-prv's
// auth.config.json.example (robot_pilot/robot_approver).
module.exports = async function robotState (req, services) {
  const { mdkClient } = services
  if (!mdkClient) throw new Error('ERR_MDK_CLIENT_UNAVAILABLE')

  const res = await mdkClient.pullTelemetry(DEVICE_ID, 'metrics')
  if (!res?.metrics) throw new Error('ERR_DEVICE_NOT_FOUND')

  return { deviceId: DEVICE_ID, ...res.metrics }
}
