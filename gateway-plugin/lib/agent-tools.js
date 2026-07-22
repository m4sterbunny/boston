'use strict'

const { z } = require('zod')
const { getRuntime } = require('./demo-runtime')

const DEVICE_ID = 'spot-1'

function buildCtx () {
  const { device } = getRuntime()
  return { deviceId: DEVICE_ID, device, config: null, services: null }
}

function textResult (data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
}

function errorResult (message) {
  return { content: [{ type: 'text', text: message }], isError: true }
}

// Every tool call goes through the same demo-runtime command map the
// robot.demo.command Gateway route uses - one dispatch path, not a third way
// of reaching the robot. Handler errors are returned as isError:true (not
// thrown) so the agent sees the message and can react instead of the SDK's
// tool-call loop dying on an uncaught exception.
async function callCommand (name, params) {
  const { commands } = getRuntime()
  try {
    const result = await commands[name](buildCtx(), params)
    return textResult(result)
  } catch (err) {
    return errorResult(err.message || String(err))
  }
}

// @anthropic-ai/claude-agent-sdk is ESM-only ("type": "module", main:
// sdk.mjs) but this project is CommonJS - dynamic import() is the standard
// interop for that, and it resolves once then stays cached.
async function buildAgentToolsServer () {
  const { tool, createSdkMcpServer } = await import('@anthropic-ai/claude-agent-sdk')

  const tools = [
    tool(
      'get_robot_state',
      "Read the robot's current pose (x, y, heading), velocity, battery, health, active command, and whether it is paused.",
      {},
      async () => {
        const { device } = getRuntime()
        return textResult(await device.getState())
      },
    ),
    tool(
      'move_to',
      'Move to an absolute (x, y) position in meters, optionally rotating to a target heading in radians (0 faces +x; positive is counter-clockwise, i.e. "turn left"). Omit heading to keep the current heading (pure translation) - both interpolate together, matching a real SE2TrajectoryCommand. Call get_robot_state first if you need the current pose to compute a relative move.',
      {
        x: z.number().min(-10).max(10),
        y: z.number().min(-10).max(10),
        heading: z.number().optional(),
        speed: z.number().min(0.1).max(0.5),
        angularSpeed: z.number().min(0.1).max(1.0).optional(),
        expiresInMs: z.number().min(100).max(10000),
      },
      async (args) => callCommand('moveTo', args),
    ),
    tool('stand', 'Stand the robot up. Required before any move_to call.', {}, async () => callCommand('stand')),
    tool('sit', 'Sit the robot down, stopping any movement.', {}, async () => callCommand('sit')),
    tool('stop', "Immediately stop the robot's current movement.", {}, async () => callCommand('stop')),
    tool('pause', "Freeze the robot's current movement in place. Call resume to continue toward the same goal.", {}, async () => callCommand('pause')),
    tool('resume', "Continue a paused movement toward its original goal from the robot's current position.", {}, async () => callCommand('resume')),
  ]

  return createSdkMcpServer({ name: 'spot', version: '1.0.0', tools })
}

module.exports = { buildAgentToolsServer }
