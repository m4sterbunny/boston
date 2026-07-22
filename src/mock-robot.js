'use strict'

const { SafetyError } = require('./errors')

const MAX_TELEMETRY_AGE_MS = 3000
const DEFAULT_ANGULAR_SPEED = 0.5

// Wrap any angle to (-pi, pi] so heading comparisons/deltas always take the
// shortest path, and so pose.heading doesn't grow unbounded over many turns.
function wrapAngle (angle) { return Math.atan2(Math.sin(angle), Math.cos(angle)) }

class MockRobot {
  constructor ({ now = () => Date.now(), controllerId = 'kernel' } = {}) {
    this.now = now
    this.controllerId = controllerId
    this.state = {
      pose: { x: 0, y: 0, heading: 0 }, velocity: { x: 0, y: 0 },
      battery_percent: 100, power_state: 'OFF', health: 'OK', estop_clear: true,
      lease_valid: true, seated: true, active_command: null, paused: false, pausedAt: null,
      updatedAt: this.now()
    }
  }

  setSafety (changes) { Object.assign(this.state, changes, { updatedAt: this.now() }); this.enforceFailClosed() }
  heartbeat () { this.state.updatedAt = this.now() }
  telemetryAge () { return this.now() - this.state.updatedAt }
  isSafe () {
    return this.state.health === 'OK' && this.state.estop_clear && this.state.lease_valid &&
      this.state.power_state === 'ON' && this.telemetryAge() <= MAX_TELEMETRY_AGE_MS
  }
  snapshot () {
    this.enforceFailClosed()
    return { ...this.state, pose: { ...this.state.pose }, velocity: { ...this.state.velocity }, telemetry_age_ms: this.telemetryAge() }
  }
  enforceFailClosed () {
    const active = this.state.active_command
    if (!active) return
    // A pause must never itself look like a timeout - only the safety check
    // (estop/lease/power/health/telemetry) can fail-closed-stop a paused robot.
    const expired = !this.state.paused && this.now() >= active.expiresAt
    if (!this.isSafe() || expired) this.stop(expired ? 'expired' : 'unsafe')
  }
  assertKernel (caller) { if (caller !== this.controllerId) throw new SafetyError('ERR_NOT_KERNEL') }
  assertSafe () {
    if (this.telemetryAge() > MAX_TELEMETRY_AGE_MS) throw new SafetyError('ERR_STALE_TELEMETRY')
    if (!this.isSafe()) throw new SafetyError('ERR_UNSAFE_STATE')
  }
  stand (caller) { this.assertKernel(caller); this.assertSafe(); this.state.seated = false; this.heartbeat(); return this.snapshot() }
  sit (caller) { this.assertKernel(caller); this.stop('sit'); this.state.seated = true; this.heartbeat(); return this.snapshot() }
  moveTo (caller, { x, y, heading, speed, angularSpeed, expiresInMs }) {
    this.assertKernel(caller); this.assertSafe()
    // heading/angularSpeed are optional - omitting heading means "keep facing
    // the way you're already facing" (a pure translation), matching a real
    // SE2TrajectoryCommand goal (x, y, angle) where all three interpolate together.
    const targetHeading = heading === undefined ? this.state.pose.heading : heading
    const angSpeed = angularSpeed === undefined ? DEFAULT_ANGULAR_SPEED : angularSpeed
    if (![x, y, targetHeading, speed, angSpeed, expiresInMs].every(Number.isFinite) ||
      Math.abs(x) > 10 || Math.abs(y) > 10 ||
      speed < 0.1 || speed > 0.5 ||
      angSpeed < 0.1 || angSpeed > 1.0 ||
      expiresInMs < 100 || expiresInMs > 10000) throw new SafetyError('ERR_INVALID_MOVE')
    if (this.state.seated) throw new SafetyError('ERR_UNSAFE_STATE', 'Robot must stand before moving')
    this.state.active_command = { type: 'moveTo', x, y, heading: wrapAngle(targetHeading), speed, angularSpeed: angSpeed, expiresAt: this.now() + expiresInMs }
    this.heartbeat(); return this.snapshot()
  }
  stop (reason = 'stop') {
    this.state.active_command = null; this.state.velocity = { x: 0, y: 0 }
    this.state.last_stop_reason = reason; this.state.paused = false; this.state.pausedAt = null
  }
  // Freeze the active command in place - the goal is retained (not cleared,
  // unlike stop()) so resume() can continue toward it. Immediate, no approval
  // needed: the ability to halt instantly is itself a safety property.
  pause (caller) {
    this.assertKernel(caller)
    if (!this.state.active_command) throw new SafetyError('ERR_NO_ACTIVE_COMMAND')
    this.assertSafe()
    if (this.state.paused) return this.snapshot()
    this.state.paused = true; this.state.pausedAt = this.now(); this.state.velocity = { x: 0, y: 0 }
    this.heartbeat(); return this.snapshot()
  }
  // Continue toward the same goal from wherever the robot now is. Shifts the
  // command's expiry forward by exactly how long it was paused, so a long
  // pause doesn't make the resumed command look like it just timed out.
  resume (caller) {
    this.assertKernel(caller)
    if (!this.state.paused) throw new SafetyError('ERR_NOT_PAUSED')
    this.assertSafe()
    this.state.active_command.expiresAt += this.now() - this.state.pausedAt
    this.state.paused = false; this.state.pausedAt = null
    this.heartbeat(); return this.snapshot()
  }
  // Administrative, not a motion command: restores pose/battery/safety/goal
  // state to a ready-to-drive default. Ungated and immediate - no caller check.
  reset () {
    this.state = {
      pose: { x: 0, y: 0, heading: 0 }, velocity: { x: 0, y: 0 },
      battery_percent: 100, power_state: 'ON', health: 'OK', estop_clear: true,
      lease_valid: true, seated: true, active_command: null, paused: false, pausedAt: null,
      updatedAt: this.now()
    }
    return this.snapshot()
  }
  tick (elapsedMs) {
    this.enforceFailClosed()
    const active = this.state.active_command
    if (active && !this.state.paused) {
      const dx = active.x - this.state.pose.x; const dy = active.y - this.state.pose.y
      const distance = Math.hypot(dx, dy); const travel = active.speed * elapsedMs / 1000
      const positionArrived = distance <= travel

      const headingDelta = wrapAngle(active.heading - this.state.pose.heading)
      const angularTravel = active.angularSpeed * elapsedMs / 1000
      const headingArrived = Math.abs(headingDelta) <= angularTravel

      if (positionArrived) { this.state.pose.x = active.x; this.state.pose.y = active.y; this.state.velocity = { x: 0, y: 0 } } else {
        this.state.velocity = { x: active.speed * dx / distance, y: active.speed * dy / distance }
        this.state.pose.x += this.state.velocity.x * elapsedMs / 1000; this.state.pose.y += this.state.velocity.y * elapsedMs / 1000
      }
      if (headingArrived) { this.state.pose.heading = active.heading } else {
        this.state.pose.heading = wrapAngle(this.state.pose.heading + Math.sign(headingDelta) * angularTravel)
      }

      if (positionArrived && headingArrived) this.stop('arrived')
    }
    this.heartbeat(); return this.snapshot()
  }
}

module.exports = { MockRobot, MAX_TELEMETRY_AGE_MS }
