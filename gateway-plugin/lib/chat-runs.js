'use strict'

const { randomUUID } = require('crypto')

// In-memory per-process run buffer for the demo chat feature. No
// persistence, no eviction - acceptable for a single-operator demo; does not
// survive a Gateway restart.
const runs = new Map()

function createRun () {
  const id = randomUUID()
  runs.set(id, { events: [], done: false })
  return id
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
}

function getEventsSince (runId, since) {
  const run = runs.get(runId)
  if (!run) throw new Error('ERR_RUN_NOT_FOUND')
  return { events: run.events.slice(since), done: run.done, cursor: run.events.length }
}

module.exports = { createRun, appendEvent, markDone, getEventsSince }
