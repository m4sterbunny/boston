"""Shared in-memory safety state for the bosdyn-protocol mock server.

Mirrors the invariants already proven in ../../src/mock-robot.js and
../../tests/control-plane.test.js (fail-closed on stale telemetry, lease
loss, e-stop, command expiry) - this is the same safety model, now backing
real bosdyn-api services instead of a plain HTTP mock.
"""

import threading
import time

MAX_TELEMETRY_AGE_S = 3.0
LEASE_RESOURCE = 'body'


class SafetyError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class RobotSafetyState:
    def __init__(self):
        self._lock = threading.Lock()
        self.health = 'OK'
        self.estop_clear = True
        self.motor_power_on = True
        self.battery_percent = 100.0
        self.seated = True
        self.pose = {'x': 0.0, 'y': 0.0, 'heading': 0.0}
        self.velocity = {'x': 0.0, 'y': 0.0}
        self.updated_at = time.monotonic()
        self.active_command = None  # {'x','y','speed','expires_at'}
        self.last_stop_reason = None

        # Lease bookkeeping - mirrors bosdyn's real epoch+sequence model.
        self.lease_epoch = None
        self.lease_sequence = []
        self.lease_owner = None

        # Auth bookkeeping.
        self.tokens = set()

    def heartbeat(self):
        self.updated_at = time.monotonic()

    def telemetry_age(self):
        return time.monotonic() - self.updated_at

    def is_safe(self):
        return (self.health == 'OK' and self.estop_clear and self.motor_power_on and
                self.lease_owner is not None and self.telemetry_age() <= MAX_TELEMETRY_AGE_S)

    def assert_safe(self):
        if self.telemetry_age() > MAX_TELEMETRY_AGE_S:
            raise SafetyError('ERR_STALE_TELEMETRY')
        if not self.is_safe():
            raise SafetyError('ERR_UNSAFE_STATE')

    def enforce_fail_closed(self):
        active = self.active_command
        if active and (not self.is_safe() or time.monotonic() >= active['expires_at']):
            self.stop('expired' if time.monotonic() >= active['expires_at'] else 'unsafe')

    def tick(self, elapsed_s):
        with self._lock:
            self.enforce_fail_closed()
            active = self.active_command
            if not active:
                return
            dx = active['x'] - self.pose['x']
            dy = active['y'] - self.pose['y']
            distance = (dx ** 2 + dy ** 2) ** 0.5
            travel = active['speed'] * elapsed_s
            if distance <= travel:
                self.pose['x'] = active['x']
                self.pose['y'] = active['y']
                self.stop('arrived')
            else:
                self.velocity = {'x': active['speed'] * dx / distance, 'y': active['speed'] * dy / distance}
                self.pose['x'] += self.velocity['x'] * elapsed_s
                self.pose['y'] += self.velocity['y'] * elapsed_s
            self.heartbeat()

    def stop(self, reason='stop'):
        self.active_command = None
        self.velocity = {'x': 0.0, 'y': 0.0}
        self.last_stop_reason = reason

    def stand(self):
        with self._lock:
            self.assert_safe()
            self.seated = False
            self.heartbeat()

    def sit(self):
        with self._lock:
            self.stop('sit')
            self.seated = True
            self.heartbeat()

    def move_to(self, x, y, speed, expires_in_s):
        with self._lock:
            self.assert_safe()
            if self.seated:
                raise SafetyError('ERR_UNSAFE_STATE')
            if not (-10 <= x <= 10) or not (-10 <= y <= 10) or not (0.1 <= speed <= 0.5):
                raise SafetyError('ERR_INVALID_MOVE')
            self.active_command = {'x': x, 'y': y, 'speed': speed, 'expires_at': time.monotonic() + expires_in_s}
            self.heartbeat()

    # --- Lease bookkeeping (real bosdyn epoch+sequence comparison) ---

    def acquire_lease(self, owner):
        with self._lock:
            if self.lease_owner is not None and self.lease_owner != owner:
                return None  # already claimed by someone else
            import uuid
            self.lease_epoch = uuid.uuid4().hex[:16]
            self.lease_sequence = [1]
            self.lease_owner = owner
            self.heartbeat()
            return self.lease_epoch, list(self.lease_sequence)

    def validate_and_advance_lease(self, epoch, sequence):
        with self._lock:
            if self.lease_epoch is None or epoch != self.lease_epoch:
                return 'STATUS_INVALID_LEASE'
            if list(sequence) < list(self.lease_sequence):
                return 'STATUS_OLDER'
            self.lease_sequence = list(sequence)
            self.heartbeat()
            return 'STATUS_OK'

    def retain_lease(self, epoch, sequence):
        return self.validate_and_advance_lease(epoch, sequence)

    def return_lease(self, epoch):
        with self._lock:
            if self.lease_epoch == epoch:
                self.lease_epoch = None
                self.lease_sequence = []
                self.lease_owner = None
                self.stop('lease_returned')
                return True
            return False
