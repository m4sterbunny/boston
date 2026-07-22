'use strict'

const { randomUUID } = require('crypto')

// In-memory per-process run buffer for the demo chat feature. No
// persistence, no eviction - acceptable for a single-operator demo; does not
// survive a Gateway restart.
const runs = new Map()

// The most recently started run, if it hasn't finished yet. Single-operator
// demo, so there's at most one live run to cancel when a manual Cancel/Reset
// takes the robot out from under it (see cancelActiveRun below).
let activeRunId = null

function createRun () {
  const id = randomUUID()
  runs.set(id, { events: [], done: false, controller: new AbortController() })
  activeRunId = id
  return id
}

function getController (runId) {
  return runs.get(runId)?.controller
}

function appendEvent (runId, event) {
  const run = runs.get(runId)
  if (!run) return
  run.events.push(event)
}

function markDone (runId) {
  const run = runs.get(runId)
  if (!run) return
  run.done = true
  if (activeRunId === runId) activeRunId = null
}

function getEventsSince (runId, since) {
  const run = runs.get(runId)
  if (!run) throw new Error('ERR_RUN_NOT_FOUND')
  return { events: run.events.slice(since), done: run.done, cursor: run.events.length }
}

// Aborts the currently in-flight run, if any. Called from the Cancel/Reset
// demo controls: an operator overriding the robot's state manually means the
// agent's in-flight plan is now based on stale assumptions, so it shouldn't
// keep issuing tool calls against a robot it no longer has an accurate model
// of (see gateway-plugin/controllers/robot-demo-cancel.js,
// robot-demo-reset.js). A no-op when no run is active.
//
// Appends the "Cancelled by operator" event itself rather than relying on
// runAgent's catch block: aborting only stops the *next* turn, so a tool
// call already in flight still resolves normally and the SDK stream can end
// without ever throwing - which would otherwise leave the log silently
// trailing off with no indication the run was deliberately stopped.
function cancelActiveRun () {
  if (!activeRunId) return
  const runId = activeRunId
  const run = runs.get(runId)
  if (!run) return
  appendEvent(runId, { type: 'error', message: 'Cancelled by operator.' })
  run.controller.abort()
  markDone(runId)
}

module.exports = { createRun, appendEvent, markDone, getEventsSince, getController, cancelActiveRun }
