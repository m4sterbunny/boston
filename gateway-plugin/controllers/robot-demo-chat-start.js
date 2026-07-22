'use strict'

const { createRun, appendEvent, markDone, getController } = require('../lib/chat-runs')
const { buildAgentToolsServer } = require('../lib/agent-tools')
const SYSTEM_PROMPT = require('../lib/agent-system-prompt')

const ALLOWED_TOOLS = [
  'mcp__spot__get_robot_state',
  'mcp__spot__move_to',
  'mcp__spot__stand',
  'mcp__spot__sit',
  'mcp__spot__stop',
  'mcp__spot__pause',
  'mcp__spot__resume',
]

// Projects the Claude Agent SDK's raw SDKMessage stream into the small,
// stable RobotDemoChatEvent shape the dashboard consumes - so the frontend
// never depends on SDK-internal message formats (see
// mdk-prv/ui/packages/ui-foundation/src/query/robot-factories.ts).
function normalizeAssistant (message) {
  const events = []
  for (const block of message.content || []) {
    if (block.type === 'text' && block.text) events.push({ type: 'text', text: block.text })
    else if (block.type === 'tool_use') events.push({ type: 'tool_call', id: block.id, name: block.name, input: block.input })
  }
  return events
}

function normalizeUser (message) {
  const events = []
  if (!Array.isArray(message.content)) return events
  for (const block of message.content) {
    if (block.type === 'tool_result') events.push({ type: 'tool_result', id: block.tool_use_id, output: block.content, isError: !!block.is_error })
  }
  return events
}

// Fire-and-forget: runs the agent loop and buffers events as they arrive.
// The controller returns {runId} immediately; robot-demo-chat-events.js
// polls the buffer (see gateway-plugin/mdk-plugin.json for why polling
// rather than a raw stream - the plugin system has no reply access to stream
// through).
async function runAgent (runId, prompt) {
  // The SDK's terminal `result` message mirrors the last assistant text
  // block verbatim as a convenience field, so appending both unconditionally
  // showed the same closing paragraph twice in the log. Tracking the last
  // assistant text lets the `result` handler skip re-appending it when it's
  // just that same text again.
  let lastAssistantText = null

  try {
    const { query } = await import('@anthropic-ai/claude-agent-sdk')
    const server = await buildAgentToolsServer()

    const stream = query({
      prompt,
      options: {
        systemPrompt: SYSTEM_PROMPT,
        mcpServers: { spot: server },
        allowedTools: ALLOWED_TOOLS,
        tools: [],
        permissionMode: 'dontAsk',
        abortController: getController(runId),
      },
    })

    for await (const message of stream) {
      if (message.type === 'assistant') {
        for (const event of normalizeAssistant(message.message)) {
          appendEvent(runId, event)
          if (event.type === 'text') lastAssistantText = event.text
        }
      } else if (message.type === 'user') {
        for (const event of normalizeUser(message.message)) appendEvent(runId, event)
      } else if (message.type === 'result') {
        if (message.subtype === 'success') {
          if (message.result !== lastAssistantText) appendEvent(runId, { type: 'result', text: message.result })
        } else {
          appendEvent(runId, { type: 'error', message: (message.errors && message.errors.join('; ')) || 'Agent run failed' })
        }
      }
    }
  } catch (err) {
    // cancelActiveRun() (see chat-runs.js) already appends "Cancelled by
    // operator." at the moment of cancellation, so skip logging a second,
    // redundant event for the abort this call triggered.
    if (!(err && err.name === 'AbortError')) appendEvent(runId, { type: 'error', message: err.message || String(err) })
  } finally {
    markDone(runId)
  }
}

module.exports = async function robotDemoChatStart (req, services) {
  const prompt = req.body && req.body.prompt
  if (!prompt || typeof prompt !== 'string') throw new Error('ERR_INVALID_PROMPT')

  const runId = createRun()
  runAgent(runId, prompt).catch(() => {}) // errors are already buffered as an 'error' event above

  return { runId }
}
