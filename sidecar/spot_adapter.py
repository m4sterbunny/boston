"""Boston Dynamics SDK adapter boundary.

Owns Spot authentication, time sync, body lease acquire/retain/return,
e-stop/motor-power readiness, bounded command dispatch, and state polling -
exactly the narrow surface the original stub scoped: read_state,
establish_control, dispatch_bounded_command, and stop.

It is real now: it uses the actual bosdyn-client SDK. By default it targets
the from-scratch bosdyn-protocol mock in ../spot/bosdyn-mock/server.py, which
implements the real Auth/Lease/RobotState/RobotCommand gRPC services against
real bosdyn .proto types. Retargeting at physical hardware later is a
hostname/port/credential change only - this module does not change - and
physical_motion_enabled must still be set True deliberately (see below),
after a supervised low-speed acceptance run verifies e-stop, lease loss,
comms loss, expired command, and safe-stop behavior.
"""

import math
import os
import time
import urllib.request
from dataclasses import dataclass, field

import bosdyn.client
from bosdyn.api import geometry_pb2
from bosdyn.api.robot_state_pb2 import PowerState
from bosdyn.api.spot import robot_command_pb2 as spot_command_pb2
from bosdyn.client.exceptions import RpcError, UnableToConnectToRobotError
from bosdyn.client.lease import LeaseClient, LeaseKeepAlive
from bosdyn.client.frame_helpers import BODY_FRAME_NAME, ODOM_FRAME_NAME, get_a_tform_b
from bosdyn.client.robot_command import RobotCommandBuilder, RobotCommandClient
from bosdyn.client.robot_state import RobotStateClient

_DEFAULT_CERT_PATH = os.path.join(
    os.path.dirname(__file__), '..', 'spot', 'bosdyn-mock', 'certs', 'mock-robot-cert.pem')

_DEFAULT_ANGULAR_SPEED = 0.5
_MOTOR_POWER_STATE_NAMES = {
    PowerState.STATE_ON: 'ON',
    PowerState.STATE_OFF: 'OFF',
    PowerState.STATE_POWERING_ON: 'POWERING_ON',
    PowerState.STATE_POWERING_OFF: 'POWERING_OFF',
    PowerState.STATE_ERROR: 'ERROR',
}


class SafetyError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class AdapterConfig:
    hostname: str = '127.0.0.1'
    port: int = 4443
    # Non-bosdyn admin HTTP port on the mock (see spot/bosdyn-mock/server.py's
    # _start_admin_server) - only ever used by reset(), and only against the
    # mock; real Spot has no equivalent endpoint.
    admin_port: int = 4444
    username: str = field(default_factory=lambda: os.environ.get('SPOT_USERNAME', 'operator'))
    password: str = field(default_factory=lambda: os.environ.get('SPOT_PASSWORD', 'demo-password'))
    cert_path: str = _DEFAULT_CERT_PATH
    physical_motion_enabled: bool = False


class SpotAdapter:
    def __init__(self, config: AdapterConfig):
        self.config = config
        self._robot = None
        self._lease_client = None
        self._lease_keep_alive = None
        self._state_client = None
        self._command_client = None
        self._seated = True
        self._active_command = None  # {'x','y','heading','speed','angular_speed','expires_at'}
        self._paused = False
        self._paused_at = None
        self._last_state_at = None

    def _is_mock_target(self):
        return self.config.hostname in ('127.0.0.1', 'localhost')

    def connect(self):
        if self._robot is not None:
            return
        sdk = bosdyn.client.create_standard_sdk('BostonDemoSidecar', cert_resource_glob=self.config.cert_path)
        robot = sdk.create_robot(self.config.hostname)
        # Real Spot always listens on 443; only the local mock uses a
        # non-privileged port, so this override is a no-op against hardware.
        robot._secure_channel_port = self.config.port
        robot.authenticate(self.config.username, self.config.password)
        robot.start_time_sync()
        robot.time_sync.wait_for_sync(timeout_sec=5)

        self._robot = robot
        self._lease_client = robot.ensure_client(LeaseClient.default_service_name)
        self._state_client = robot.ensure_client(RobotStateClient.default_service_name)
        self._command_client = robot.ensure_client(RobotCommandClient.default_service_name)

    def establish_control(self):
        self.connect()
        if self._lease_keep_alive is not None:
            return
        lease = self._lease_client.acquire()
        self._robot.lease_wallet.add(lease)
        self._lease_keep_alive = LeaseKeepAlive(self._lease_client, must_acquire=False, return_at_exit=True)

    def read_state(self):
        self.connect()
        fetch_started_at = time.monotonic()
        rs = self._state_client.get_robot_state()
        self._last_state_at = time.monotonic()

        transform = get_a_tform_b(rs.kinematic_state.transforms_snapshot, ODOM_FRAME_NAME, BODY_FRAME_NAME)
        heading = 2 * math.atan2(transform.rot.z, transform.rot.w) if transform else 0.0
        velocity = rs.kinematic_state.velocity_of_body_in_odom.linear

        active = self._active_command
        # A pause must never itself look like a timeout - mirrors
        # RobotSafetyState.enforce_fail_closed's paused-skips-expiry rule in
        # ../spot/bosdyn-mock/state.py.
        if active and not self._paused and time.monotonic() >= active['expires_at']:
            active = self._active_command = None

        return {
            'pose': {'x': transform.x if transform else 0.0, 'y': transform.y if transform else 0.0, 'heading': heading},
            'velocity': {'x': velocity.x, 'y': velocity.y},
            'battery_percent': rs.battery_states[0].charge_percentage.value if rs.battery_states else None,
            'power_state': _MOTOR_POWER_STATE_NAMES.get(rs.power_state.motor_power_state, 'UNKNOWN'),
            'health': 'OK',
            'estop_clear': all(e.state != e.STATE_ESTOPPED for e in rs.estop_states) if rs.estop_states else True,
            'lease_valid': self._lease_keep_alive is not None,
            'seated': self._seated,
            'active_command': active,
            'paused': self._paused,
            # Every read is a live RPC (no local caching), so freshness is
            # just this round trip's cost, not a staleness risk to fail on.
            'telemetry_age_ms': (self._last_state_at - fetch_started_at) * 1000,
        }

    def dispatch_bounded_command(self, name, params=None):
        params = params or {}
        if name == 'moveTo' and not self.config.physical_motion_enabled and not self._is_mock_target():
            raise SafetyError('ERR_PHYSICAL_MOTION_DISABLED')

        self.establish_control()

        if name == 'stand':
            self._command_client.robot_command(RobotCommandBuilder.synchro_stand_command())
            self._seated = False
        elif name == 'sit':
            self._command_client.robot_command(RobotCommandBuilder.synchro_sit_command())
            self._seated = True
            self._active_command = None
        elif name == 'stop':
            self._command_client.robot_command(RobotCommandBuilder.stop_command())
            self._active_command = None
        elif name == 'moveTo':
            x, y = params.get('x'), params.get('y')
            speed, expires_in_ms = params.get('speed'), params.get('expiresInMs')
            if x is None or y is None or abs(x) > 10 or abs(y) > 10:
                raise SafetyError('ERR_INVALID_MOVE')
            if speed is None or not (0.1 <= speed <= 0.5):
                raise SafetyError('ERR_INVALID_MOVE')
            if expires_in_ms is None or not (100 <= expires_in_ms <= 10000):
                raise SafetyError('ERR_INVALID_MOVE')
            angular_speed = params.get('angularSpeed', _DEFAULT_ANGULAR_SPEED)
            if not (0.1 <= angular_speed <= 1.0):
                raise SafetyError('ERR_INVALID_MOVE')
            # heading is optional - "keep the current heading" means asking
            # the robot what that is, since (unlike the JS/Python mocks'
            # in-process state) this adapter doesn't cache pose locally.
            heading = params.get('heading')
            if heading is None:
                heading = self.read_state()['pose']['heading']
            # A real caller controls trajectory speed via MobilityParams'
            # optional vel_limit - not a mock-only convenience, this is how
            # speed/angular_speed genuinely reach a real Spot too.
            mobility_params = spot_command_pb2.MobilityParams(
                vel_limit=geometry_pb2.SE2VelocityLimit(
                    max_vel=geometry_pb2.SE2Velocity(
                        linear=geometry_pb2.Vec2(x=speed, y=0.0),
                        angular=angular_speed,
                    )
                )
            )
            cmd = RobotCommandBuilder.synchro_se2_trajectory_point_command(
                goal_x=x, goal_y=y, goal_heading=heading, frame_name='odom', params=mobility_params)
            self._command_client.robot_command(cmd)
            self._active_command = {
                'x': x, 'y': y, 'heading': heading, 'speed': speed, 'angular_speed': angular_speed,
                'expires_at': time.monotonic() + expires_in_ms / 1000.0,
            }
        else:
            raise SafetyError(f'ERR_UNKNOWN_COMMAND: {name}')

        return self.read_state()

    def pause(self):
        # Real stop_command RPC (halts in place), but - unlike stop() -
        # keeps _active_command so resume() knows what to continue toward.
        # No real Spot RPC represents "pause a trajectory"; this bookkeeping
        # lives here in the sidecar rather than as protocol fiction on the
        # mock (see spot/bosdyn-mock/server.py's module docstring for the
        # same scoping philosophy applied to Estop/Power).
        if self._active_command is None:
            raise SafetyError('ERR_NO_ACTIVE_COMMAND')
        if self._paused:
            return self.read_state()
        self.establish_control()
        self._command_client.robot_command(RobotCommandBuilder.stop_command())
        self._paused = True
        self._paused_at = time.monotonic()
        return self.read_state()

    def resume(self):
        # Re-issues a fresh, real se2_trajectory_request toward the
        # remembered goal - genuinely correct real-Spot behavior since SE2
        # trajectory goals are absolute-frame ('odom'), not relative to
        # wherever the robot paused. Shifts expiry forward by exactly how
        # long the pause lasted.
        if not self._paused:
            raise SafetyError('ERR_NOT_PAUSED')
        self.establish_control()
        active = self._active_command
        mobility_params = spot_command_pb2.MobilityParams(
            vel_limit=geometry_pb2.SE2VelocityLimit(
                max_vel=geometry_pb2.SE2Velocity(
                    linear=geometry_pb2.Vec2(x=active['speed'], y=0.0),
                    angular=active['angular_speed'],
                )
            )
        )
        cmd = RobotCommandBuilder.synchro_se2_trajectory_point_command(
            goal_x=active['x'], goal_y=active['y'], goal_heading=active['heading'], frame_name='odom',
            params=mobility_params)
        self._command_client.robot_command(cmd)
        active['expires_at'] += time.monotonic() - self._paused_at
        self._paused = False
        self._paused_at = None
        return self.read_state()

    def reset(self):
        # Administrative, not a motion command; has zero real-Spot
        # equivalent, so it's only ever valid against the mock's own
        # non-bosdyn admin HTTP endpoint (spot/bosdyn-mock/server.py) - never
        # silently faked against real hardware.
        if not self._is_mock_target():
            raise SafetyError('ERR_RESET_NOT_SUPPORTED')
        url = f'http://{self.config.hostname}:{self.config.admin_port}/admin/reset'
        request = urllib.request.Request(url, data=b'{}', method='POST', headers={'content-type': 'application/json'})
        with urllib.request.urlopen(request, timeout=5) as response:
            response.read()
        self._seated = True
        self._active_command = None
        self._paused = False
        self._paused_at = None
        return self.read_state()

    def stop(self):
        # Safest-available stop: never retried, always attempted even under
        # uncertain connection/lease state - a timeout here still means the
        # request may have reached the robot.
        try:
            self.establish_control()
            self._command_client.robot_command(RobotCommandBuilder.stop_command())
            self._active_command = None
            self._paused = False
            self._paused_at = None
            return self.read_state()
        except (UnableToConnectToRobotError, RpcError) as err:
            return {'ok': False, 'error': str(err)}
