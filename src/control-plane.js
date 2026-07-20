'use strict'

const { SafetyError } = require('./errors')

const rolePermissions = {
  robot_viewer: ['robot:r'], robot_pilot: ['robot:r', 'robot:submit'], robot_approver: ['robot:r', 'robot:approve']
}

class KernelController {
  constructor (robot) { this.robot = robot; this.available = true; this.controllerId = 'kernel' }
  setAvailable (available) { this.available = available; if (!available) this.robot.stop('kernel_unavailable') }
  execute (command) {
    if (!this.available) throw new SafetyError('ERR_KERNEL_UNAVAILABLE')
    if (command.name === 'moveTo') return this.robot.moveTo(this.controllerId, command.params)
    if (command.name === 'stop') return this.robot.stop('kernel_stop')
    if (command.name === 'stand') return this.robot.stand(this.controllerId)
    if (command.name === 'sit') return this.robot.sit(this.controllerId)
    throw new SafetyError('ERR_UNKNOWN_COMMAND')
  }
}

class Gateway {
  constructor ({ kernel, now = () => Date.now() }) { this.kernel = kernel; this.now = now; this.actions = new Map(); this.nextId = 1 }
  permissions (role) { return rolePermissions[role] || [] }
  require (role, permission) { if (!this.permissions(role).includes(permission)) throw new SafetyError('ERR_FORBIDDEN') }
  state (role) { this.require(role, 'robot:r'); return { robot: this.kernel.robot.snapshot(), kernelAvailable: this.kernel.available } }
  submit (role, command) {
    this.require(role, 'robot:submit')
    if (!this.kernel.available) throw new SafetyError('ERR_KERNEL_UNAVAILABLE')
    // Gateway checks current safety before queuing so unsafe actions are not retained for later surprise execution.
    this.kernel.robot.assertSafe()
    const action = { id: String(this.nextId++), status: 'pending', submittedBy: role, command, createdAt: this.now() }
    this.actions.set(action.id, action); return action
  }
  list (role) { this.require(role, 'robot:r'); return [...this.actions.values()] }
  vote (role, id, approve) {
    this.require(role, 'robot:approve'); const action = this.actions.get(id)
    if (!action || action.status !== 'pending') throw new SafetyError('ERR_ACTION_NOT_PENDING')
    if (!approve) { action.status = 'rejected'; return action }
    // Re-check every condition at dispatch time; authorization is never a cached safety decision.
    action.status = 'approved'
    try { action.result = this.kernel.execute(action.command); action.status = 'executed' } catch (err) { action.status = 'failed'; action.error = err.code || err.message }
    return action
  }
  cancel (role, id) { this.require(role, 'robot:submit'); const action = this.actions.get(id); if (!action || action.status !== 'pending') throw new SafetyError('ERR_ACTION_NOT_PENDING'); action.status = 'cancelled'; return action }
}

module.exports = { Gateway, KernelController, rolePermissions }
