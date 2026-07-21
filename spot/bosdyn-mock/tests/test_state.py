"""Fail-closed invariants for RobotSafetyState - the same safety model
mirrored by ../../tests/control-plane.test.js, now backing the real bosdyn
protocol services instead of a plain HTTP mock."""

import os
import sys
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from state import RobotSafetyState, SafetyError, LEASE_RESOURCE  # noqa: E402


class RobotSafetyStateTest(unittest.TestCase):
    def make_state(self):
        s = RobotSafetyState()
        s.acquire_lease('pilot-app')
        return s

    def test_moveTo_rejected_while_seated(self):
        s = self.make_state()
        with self.assertRaises(SafetyError) as ctx:
            s.move_to(1, 0, speed=0.3, expires_in_s=5)
        self.assertEqual(ctx.exception.code, 'ERR_UNSAFE_STATE')

    def test_stand_rejected_without_lease(self):
        s = RobotSafetyState()  # no lease acquired
        with self.assertRaises(SafetyError) as ctx:
            s.stand()
        self.assertEqual(ctx.exception.code, 'ERR_UNSAFE_STATE')

    def test_moveTo_rejected_when_estopped(self):
        s = self.make_state()
        s.stand()
        s.estop_clear = False
        with self.assertRaises(SafetyError) as ctx:
            s.move_to(1, 0, speed=0.3, expires_in_s=5)
        self.assertEqual(ctx.exception.code, 'ERR_UNSAFE_STATE')

    def test_moveTo_validates_bounded_params(self):
        s = self.make_state()
        s.stand()
        with self.assertRaises(SafetyError) as ctx:
            s.move_to(999, 0, speed=0.3, expires_in_s=5)
        self.assertEqual(ctx.exception.code, 'ERR_INVALID_MOVE')

    def test_command_expiry_stops_the_robot(self):
        s = self.make_state()
        s.stand()
        s.move_to(5, 0, speed=0.1, expires_in_s=0.05)
        time.sleep(0.1)
        s.tick(0.01)
        self.assertIsNone(s.active_command)
        self.assertEqual(s.last_stop_reason, 'expired')

    def test_lease_loss_stops_active_movement(self):
        s = self.make_state()
        s.stand()
        s.move_to(5, 0, speed=0.1, expires_in_s=10)
        self.assertIsNotNone(s.active_command)
        s.return_lease(s.lease_epoch)
        self.assertIsNone(s.active_command)
        self.assertEqual(s.last_stop_reason, 'lease_returned')

    def test_lease_cannot_be_acquired_twice_by_different_owners(self):
        s = RobotSafetyState()
        s.acquire_lease('pilot-app')
        self.assertIsNone(s.acquire_lease('other-app'))

    def test_lease_sequence_must_advance(self):
        s = self.make_state()
        epoch = s.lease_epoch
        self.assertEqual(s.validate_and_advance_lease(epoch, [2]), 'STATUS_OK')
        self.assertEqual(s.validate_and_advance_lease(epoch, [1]), 'STATUS_OLDER')
        self.assertEqual(s.validate_and_advance_lease('wrong-epoch', [3]), 'STATUS_INVALID_LEASE')

    def test_worker_rejects_direct_move_when_not_powered(self):
        s = self.make_state()
        s.stand()
        s.motor_power_on = False
        with self.assertRaises(SafetyError) as ctx:
            s.move_to(1, 0, speed=0.3, expires_in_s=5)
        self.assertEqual(ctx.exception.code, 'ERR_UNSAFE_STATE')

    def test_idle_ticking_does_not_go_stale(self):
        # Regression: tick() used to only heartbeat while a command was
        # active, so an idle robot's telemetry_age grew unbounded and the
        # next write failed closed with ERR_STALE_TELEMETRY even though
        # nothing was actually wrong (mirrors the same fix and the same
        # empirical repro used on ../../src/mock-robot.js).
        s = self.make_state()
        for _ in range(40):
            time.sleep(0.1)
            s.tick(0.1)
        s.stand()  # would raise ERR_STALE_TELEMETRY before the fix

    def test_heading_interpolates_toward_goal_and_arrives(self):
        s = self.make_state()
        s.stand()
        s.move_to(0, 0, speed=0.3, expires_in_s=5, heading=1.5707963267948966)  # turn left 90 deg in place
        for _ in range(40):
            time.sleep(0.1)
            s.tick(0.1)
        self.assertIsNone(s.active_command)
        self.assertEqual(s.last_stop_reason, 'arrived')
        self.assertAlmostEqual(s.pose['heading'], 1.5707963267948966, places=2)
        self.assertAlmostEqual(s.pose['x'], 0.0, places=2)
        self.assertAlmostEqual(s.pose['y'], 0.0, places=2)

    def test_reset_restores_ready_to_drive_defaults(self):
        s = self.make_state()
        s.stand()
        s.move_to(3, 0, speed=0.3, expires_in_s=5)
        s.battery_percent = 12.0
        s.estop_clear = False
        lease_epoch_before = s.lease_epoch

        s.reset()

        self.assertEqual(s.pose, {'x': 0.0, 'y': 0.0, 'heading': 0.0})
        self.assertEqual(s.velocity, {'x': 0.0, 'y': 0.0})
        self.assertIsNone(s.active_command)
        self.assertTrue(s.seated)
        self.assertTrue(s.estop_clear)
        self.assertTrue(s.motor_power_on)
        self.assertEqual(s.battery_percent, 100.0)
        # Reset is administrative, not a full factory wipe - the sidecar's
        # already-acquired lease must survive a reset (see state.py's reset()
        # docstring comment), unlike battery/pose/faults which do get wiped.
        self.assertEqual(s.lease_epoch, lease_epoch_before)


if __name__ == '__main__':
    unittest.main()
