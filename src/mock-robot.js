'use strict'

const { SafetyError } = require('./errors')

const MAX_TELEMETRY_AGE_MS = 3000

class MockRobot {
  constructor ({ now = () => Date.now(), controllerId = 'kernel' } = {}) {
    this.now = now
    this.controllerId = controllerId
    this.state = {
      pose: { x: 0, y: 0, heading: 0 }, velocity: { x: 0, y: 0 },
      battery_percent: 100, power_state: 'OFF', health: 'OK', estop_clear: true,
      lease_valid: true, seated: true, active_command: null, updatedAt: this.now()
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
    if (active && (!this.isSafe() || this.now() >= active.expiresAt)) this.stop(active && this.now() >= active.expiresAt ? 'expired' : 'unsafe')
  }
  assertKernel (caller) { if (caller !== this.controllerId) throw new SafetyError('ERR_NOT_KERNEL') }
  assertSafe () {
    if (this.telemetryAge() > MAX_TELEMETRY_AGE_MS) throw new SafetyError('ERR_STALE_TELEMETRY')
    if (!this.isSafe()) throw new SafetyError('ERR_UNSAFE_STATE')
  }
  stand (caller) { this.assertKernel(caller); this.assertSafe(); this.state.seated = false; this.heartbeat(); return this.snapshot() }
  sit (caller) { this.assertKernel(caller); this.stop('sit'); this.state.seated = true; this.heartbeat(); return this.snapshot() }
  moveTo (caller, { x, y, speed, expiresInMs }) {
    this.assertKernel(caller); this.assertSafe()
    if (![x, y, speed, expiresInMs].every(Number.isFinite) || Math.abs(x) > 10 || Math.abs(y) > 10 || speed < 0.1 || speed > 0.5 || expiresInMs < 100 || expiresInMs > 10000) throw new SafetyError('ERR_INVALID_MOVE')
    if (this.state.seated) throw new SafetyError('ERR_UNSAFE_STATE', 'Robot must stand before moving')
    this.state.active_command = { type: 'moveTo', x, y, speed, expiresAt: this.now() + expiresInMs }
    this.heartbeat(); return this.snapshot()
  }
  stop (reason = 'stop') { this.state.active_command = null; this.state.velocity = { x: 0, y: 0 }; this.state.last_stop_reason = reason }
  tick (elapsedMs) {
    this.enforceFailClosed()
    const active = this.state.active_command
    if (!active) return this.snapshot()
    const dx = active.x - this.state.pose.x; const dy = active.y - this.state.pose.y
    const distance = Math.hypot(dx, dy); const travel = active.speed * elapsedMs / 1000
    if (distance <= travel) { this.state.pose.x = active.x; this.state.pose.y = active.y; this.stop('arrived') } else {
      this.state.velocity = { x: active.speed * dx / distance, y: active.speed * dy / distance }
      this.state.pose.x += this.state.velocity.x * elapsedMs / 1000; this.state.pose.y += this.state.velocity.y * elapsedMs / 1000
    }
    this.heartbeat(); return this.snapshot()
  }
}

module.exports = { MockRobot, MAX_TELEMETRY_AGE_MS }
