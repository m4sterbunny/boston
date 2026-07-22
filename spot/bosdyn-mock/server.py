"""A from-scratch, protocol-compatible fake Spot: implements the real bosdyn-api
gRPC service surface (Auth, Directory, TimeSync, Lease, RobotState, RobotCommand,
RobotId) against real bosdyn .proto message types, so the unmodified real
bosdyn-client Python SDK can connect to it exactly as it would to physical
hardware. See ../../HANDOFF.md for what is and is not covered.

Scope decision: EstopService and PowerService are intentionally not implemented.
RobotCommandServicer enforces estop/motor-power state directly from the shared
RobotSafetyState model instead of requiring the full separate E-stop keepalive
protocol - this keeps the mock tractable while the services that matter for the
"drive it via the real Boston Dynamics API" claim (Auth, Lease, RobotState,
RobotCommand) are real.
"""

import sys
import os
import math
import threading
import time
import uuid
from concurrent import futures
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import grpc

from bosdyn.api import (
    auth_pb2, auth_service_pb2_grpc,
    directory_pb2, directory_service_pb2_grpc,
    time_sync_pb2, time_sync_service_pb2_grpc,
    lease_pb2, lease_service_pb2_grpc,
    robot_state_pb2, robot_state_service_pb2_grpc,
    robot_command_pb2, robot_command_service_pb2_grpc,
    robot_id_pb2, robot_id_service_pb2_grpc,
    geometry_pb2,
)
from bosdyn.api.spot import robot_command_pb2 as spot_command_pb2
from bosdyn.client import frame_helpers

sys.path.insert(0, os.path.dirname(__file__))
from state import RobotSafetyState, SafetyError, LEASE_RESOURCE  # noqa: E402
from certs import ensure_cert, CERT_PATH  # noqa: E402

DEMO_USERNAME = os.environ.get('SPOT_MOCK_USERNAME', 'operator')
DEMO_PASSWORD = os.environ.get('SPOT_MOCK_PASSWORD', 'demo-password')

SERVICES = [
    ('auth', 'bosdyn.api.AuthService'),
    ('directory', 'bosdyn.api.DirectoryService'),
    ('time-sync', 'bosdyn.api.TimeSyncService'),
    ('lease', 'bosdyn.api.LeaseService'),
    ('robot-state', 'bosdyn.api.RobotStateService'),
    ('robot-command', 'bosdyn.api.RobotCommandService'),
    ('robot-id', 'bosdyn.api.RobotIdService'),
]

# auth/directory/robot-id use bosdyn-client's hardcoded bootstrap authorities
# (auth.spot.robot / api.spot.robot / id.spot.robot); every other service gets
# its authority from this mock's own ListServiceEntries. Same *.spot.robot
# suffix throughout so one cert SAN (see certs.py) covers all of them.



def _fill_header(response, request):
    # Every bosdyn response carries a ResponseHeader; a minimal but valid one
    # is enough for the SDK's response-processor chain to accept the reply.
    if request.HasField('header'):
        response.header.request_header.CopyFrom(request.header)
    response.header.request_received_timestamp.GetCurrentTime()
    response.header.response_timestamp.GetCurrentTime()
    response.header.error.code = 1  # CODE_OK
    return response


class AuthServicer(auth_service_pb2_grpc.AuthServiceServicer):
    def __init__(self, state):
        self._state = state

    def GetAuthToken(self, request, context):
        response = auth_pb2.GetAuthTokenResponse()
        if request.token:
            # Token refresh path: accept any token this mock previously issued.
            if request.token in self._state.tokens:
                response.status = auth_pb2.GetAuthTokenResponse.STATUS_OK
                response.token = request.token
            else:
                response.status = auth_pb2.GetAuthTokenResponse.STATUS_INVALID_TOKEN
            return _fill_header(response, request)

        if request.username == DEMO_USERNAME and request.password == DEMO_PASSWORD:
            token = uuid.uuid4().hex
            self._state.tokens.add(token)
            response.status = auth_pb2.GetAuthTokenResponse.STATUS_OK
            response.token = token
        else:
            response.status = auth_pb2.GetAuthTokenResponse.STATUS_INVALID_LOGIN
        return _fill_header(response, request)


class DirectoryServicer(directory_service_pb2_grpc.DirectoryServiceServicer):
    def _entries(self):
        entries = []
        for name, service_type in SERVICES:
            entry = directory_pb2.ServiceEntry(name=name, type=service_type, authority=f'{name}.spot.robot')
            entry.last_update.GetCurrentTime()
            entries.append(entry)
        return entries

    def ListServiceEntries(self, request, context):
        response = directory_pb2.ListServiceEntriesResponse(service_entries=self._entries())
        return _fill_header(response, request)

    def GetServiceEntry(self, request, context):
        response = directory_pb2.GetServiceEntryResponse()
        for entry in self._entries():
            if entry.name == request.service_name:
                response.service_entry.CopyFrom(entry)
                response.status = directory_pb2.GetServiceEntryResponse.STATUS_OK
                return _fill_header(response, request)
        response.status = directory_pb2.GetServiceEntryResponse.STATUS_NONEXISTENT_SERVICE
        return _fill_header(response, request)


class TimeSyncServicer(time_sync_service_pb2_grpc.TimeSyncServiceServicer):
    # Server and client run on the same host for this mock, so clock skew is
    # genuinely ~0 - one round trip is enough to report STATUS_OK, unlike a
    # real network link where TimeSyncThread needs several samples.
    def TimeSyncUpdate(self, request, context):
        response = time_sync_pb2.TimeSyncUpdateResponse()
        now = time.time()
        response.state.status = time_sync_pb2.TimeSyncState.STATUS_OK
        response.state.best_estimate.round_trip_time.FromSeconds(0)
        response.state.best_estimate.clock_skew.FromSeconds(0)
        response.state.measurement_time.FromSeconds(int(now))
        response.clock_identifier = 'spot-mock-clock'
        return _fill_header(response, request)


class LeaseServicer(lease_service_pb2_grpc.LeaseServiceServicer):
    def __init__(self, state):
        self._state = state

    def AcquireLease(self, request, context):
        response = lease_pb2.AcquireLeaseResponse()
        owner_name = request.header.client_name if request.HasField('header') else 'unknown'
        result = self._state.acquire_lease(owner_name)
        if result is None:
            response.status = lease_pb2.AcquireLeaseResponse.STATUS_RESOURCE_ALREADY_CLAIMED
            response.lease_owner.client_name = self._state.lease_owner or ''
            return _fill_header(response, request)
        epoch, sequence = result
        response.status = lease_pb2.AcquireLeaseResponse.STATUS_OK
        response.lease.resource = LEASE_RESOURCE
        response.lease.epoch = epoch
        response.lease.sequence.extend(sequence)
        response.lease.client_names.append(owner_name)
        return _fill_header(response, request)

    def RetainLease(self, request, context):
        response = lease_pb2.RetainLeaseResponse()
        status = self._state.retain_lease(request.lease.epoch, list(request.lease.sequence))
        response.lease_use_result.status = getattr(lease_pb2.LeaseUseResult, status)
        response.lease_use_result.attempted_lease.CopyFrom(request.lease)
        return _fill_header(response, request)

    def ReturnLease(self, request, context):
        response = lease_pb2.ReturnLeaseResponse()
        ok = self._state.return_lease(request.lease.epoch)
        response.status = lease_pb2.ReturnLeaseResponse.STATUS_OK if ok else lease_pb2.ReturnLeaseResponse.STATUS_NOT_ACTIVE_LEASE
        return _fill_header(response, request)

    def TakeLease(self, request, context):
        response = lease_pb2.TakeLeaseResponse()
        owner_name = request.header.client_name if request.HasField('header') else 'unknown'
        self._state.lease_owner = None  # force-take, mirroring the real service's override semantics
        epoch, sequence = self._state.acquire_lease(owner_name)
        response.status = lease_pb2.TakeLeaseResponse.STATUS_OK
        response.lease.resource = LEASE_RESOURCE
        response.lease.epoch = epoch
        response.lease.sequence.extend(sequence)
        response.lease.client_names.append(owner_name)
        return _fill_header(response, request)

    def ListLeases(self, request, context):
        response = lease_pb2.ListLeasesResponse()
        if self._state.lease_owner:
            resource = response.resources.add()
            resource.resource = LEASE_RESOURCE
            resource.lease.resource = LEASE_RESOURCE
            resource.lease.epoch = self._state.lease_epoch
            resource.lease.sequence.extend(self._state.lease_sequence)
            resource.lease_owner.client_name = self._state.lease_owner
        return _fill_header(response, request)


class RobotStateServicer(robot_state_service_pb2_grpc.RobotStateServiceServicer):
    def __init__(self, state):
        self._state = state

    def GetRobotState(self, request, context):
        response = robot_state_pb2.RobotStateResponse()
        s = self._state
        rs = response.robot_state
        rs.power_state.motor_power_state = (
            robot_state_pb2.PowerState.STATE_ON if s.motor_power_on else robot_state_pb2.PowerState.STATE_OFF)
        rs.power_state.timestamp.GetCurrentTime()

        battery = rs.battery_states.add()
        battery.identifier = 'mock-battery-0'
        battery.charge_percentage.value = s.battery_percent
        battery.timestamp.GetCurrentTime()

        estop = rs.estop_states.add()
        estop.name = 'mock-estop'
        estop.state = (robot_state_pb2.EStopState.STATE_NOT_ESTOPPED if s.estop_clear
                       else robot_state_pb2.EStopState.STATE_ESTOPPED)
        estop.timestamp.GetCurrentTime()

        rs.kinematic_state.acquisition_timestamp.GetCurrentTime()
        pose = geometry_pb2.SE3Pose(
            position=geometry_pb2.Vec3(x=s.pose['x'], y=s.pose['y'], z=0.0),
            rotation=geometry_pb2.Quaternion(w=math.cos(s.pose['heading'] / 2), z=math.sin(s.pose['heading'] / 2)))
        snapshot = rs.kinematic_state.transforms_snapshot
        # odom is the tree root - frame_helpers.validate_frame_tree_snapshot requires a
        # self-entry with an empty parent_frame_name to terminate the upward walk.
        snapshot.child_to_parent_edge_map[frame_helpers.ODOM_FRAME_NAME].CopyFrom(
            geometry_pb2.FrameTreeSnapshot.ParentEdge(parent_frame_name='', parent_tform_child=geometry_pb2.SE3Pose(
                position=geometry_pb2.Vec3(x=0, y=0, z=0), rotation=geometry_pb2.Quaternion(w=1))))
        snapshot.child_to_parent_edge_map[frame_helpers.BODY_FRAME_NAME].CopyFrom(
            geometry_pb2.FrameTreeSnapshot.ParentEdge(parent_frame_name=frame_helpers.ODOM_FRAME_NAME, parent_tform_child=pose))
        rs.kinematic_state.velocity_of_body_in_odom.linear.x = s.velocity['x']
        rs.kinematic_state.velocity_of_body_in_odom.linear.y = s.velocity['y']
        return _fill_header(response, request)


class RobotCommandServicer(robot_command_service_pb2_grpc.RobotCommandServiceServicer):
    def __init__(self, state):
        self._state = state
        self._next_command_id = 1

    def _check_lease(self, request):
        if not request.HasField('lease') or not request.lease.epoch:
            return lease_pb2.LeaseUseResult.STATUS_INVALID_LEASE
        status = self._state.validate_and_advance_lease(request.lease.epoch, list(request.lease.sequence))
        return getattr(lease_pb2.LeaseUseResult, status)

    def RobotCommand(self, request, context):
        response = robot_command_pb2.RobotCommandResponse()
        lease_status = self._check_lease(request)
        response.lease_use_result.status = lease_status
        if lease_status != lease_pb2.LeaseUseResult.STATUS_OK:
            response.status = robot_command_pb2.RobotCommandResponse.STATUS_INVALID_REQUEST
            response.message = 'ERR_INVALID_LEASE'
            return _fill_header(response, request)

        command = request.command
        # RobotCommandBuilder.stop_command() is a full_body_command, not a
        # synchronized mobility command - both paths are real and need to be
        # checked, matching the real RobotCommand oneof structure.
        if command.WhichOneof('command') == 'full_body_command':
            which = 'stop_request' if command.full_body_command.WhichOneof('command') == 'stop_request' else None
            mobility = None
        else:
            mobility = command.synchronized_command.mobility_command
            which = mobility.WhichOneof('command')

        try:
            if which == 'stand_request':
                self._state.stand()
            elif which == 'sit_request':
                self._state.sit()
            elif which == 'stop_request':
                self._state.stop('command_stop')
            elif which == 'se2_trajectory_request':
                traj = mobility.se2_trajectory_request.trajectory
                point = traj.points[-1].pose if traj.points else None
                if point is None:
                    raise SafetyError('ERR_INVALID_MOVE')
                # Real SE2TrajectoryCommand goals are (x, y, angle) together:
                # SE2Pose carries angle as a plain scalar field (unlike SE3Pose's
                # quaternion rotation used in RobotStateServicer.GetRobotState),
                # so whatever goal_heading the sidecar's
                # synchro_se2_trajectory_point_command sent round-trips as-is.
                # speed/angular_speed come from the real optional MobilityParams
                # vel_limit.max_vel field (packed as an Any on mobility.params) -
                # this is genuinely how a real bosdyn caller controls trajectory
                # speed, not a mock-only convenience. expires_in_s stays a fixed
                # pragmatic default: real bosdyn derives it from end_time on the
                # trajectory command's header, which sidecar/spot_adapter.py
                # does not currently set - a smaller, separate scope decision
                # than speed/heading, in the same documented spirit as this
                # file's Estop/Power-service skip.
                speed, angular_speed = 0.4, 0.5
                if mobility.HasField('params'):
                    params = spot_command_pb2.MobilityParams()
                    if mobility.params.Unpack(params) and params.HasField('vel_limit'):
                        max_vel = params.vel_limit.max_vel
                        speed = math.hypot(max_vel.linear.x, max_vel.linear.y) or speed
                        angular_speed = abs(max_vel.angular) or angular_speed
                self._state.move_to(
                    point.position.x, point.position.y, speed=speed, expires_in_s=10.0,
                    heading=point.angle, angular_speed=angular_speed)
            else:
                response.status = robot_command_pb2.RobotCommandResponse.STATUS_UNSUPPORTED
                response.message = f'ERR_UNSUPPORTED_COMMAND: {which}'
                return _fill_header(response, request)
        except SafetyError as err:
            response.status = robot_command_pb2.RobotCommandResponse.STATUS_NOT_POWERED_ON
            response.message = err.code
            return _fill_header(response, request)

        response.status = robot_command_pb2.RobotCommandResponse.STATUS_OK
        response.robot_command_id = self._next_command_id
        self._next_command_id += 1
        return _fill_header(response, request)

    def RobotCommandFeedback(self, request, context):
        response = robot_command_pb2.RobotCommandFeedbackResponse()
        return _fill_header(response, request)

    def ClearBehaviorFault(self, request, context):
        response = robot_command_pb2.ClearBehaviorFaultResponse()
        response.status = robot_command_pb2.ClearBehaviorFaultResponse.STATUS_CLEARED
        return _fill_header(response, request)


class RobotIdServicer(robot_id_service_pb2_grpc.RobotIdServiceServicer):
    def GetRobotId(self, request, context):
        response = robot_id_pb2.RobotIdResponse()
        response.robot_id.serial_number = 'MOCK-SPOT-1'
        response.robot_id.species = 'spot'
        response.robot_id.nickname = 'BostonMockSpot'
        return _fill_header(response, request)


def _start_ticker(state, interval_s=0.1):
    stop_event = threading.Event()

    def loop():
        while not stop_event.wait(interval_s):
            state.tick(interval_s)

    thread = threading.Thread(target=loop, daemon=True)
    thread.start()
    return stop_event


def _make_admin_reset_handler(state):
    # Deliberately NOT part of the bosdyn .proto service surface - reset has
    # zero real-Spot equivalent (no RPC un-does a battery/pose/fault state
    # back to factory defaults), so it's a plain HTTP admin endpoint
    # alongside the gRPC server instead of a fake RPC bolted onto real
    # bosdyn services. Same deliberate-scope-decision spirit as this file's
    # Estop/Power-service skip (see the module docstring).
    class AdminHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != '/admin/reset':
                self.send_response(404)
                self.end_headers()
                return
            state.reset()
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):
            pass  # quiet - the gRPC server's own logging covers this process

    return AdminHandler


def _start_admin_server(state, host='127.0.0.1', port=4444):
    httpd = ThreadingHTTPServer((host, port), _make_admin_reset_handler(state))
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


def serve(host='127.0.0.1', port=4443, admin_port=4444, state=None):
    state = state or RobotSafetyState()
    cert, key = ensure_cert(common_name=host)
    ticker_stop = _start_ticker(state)
    admin_httpd = _start_admin_server(state, host=host, port=admin_port)

    server = grpc.server(futures.ThreadPoolExecutor(max_workers=8))
    auth_service_pb2_grpc.add_AuthServiceServicer_to_server(AuthServicer(state), server)
    directory_service_pb2_grpc.add_DirectoryServiceServicer_to_server(DirectoryServicer(), server)
    time_sync_service_pb2_grpc.add_TimeSyncServiceServicer_to_server(TimeSyncServicer(), server)
    lease_service_pb2_grpc.add_LeaseServiceServicer_to_server(LeaseServicer(state), server)
    robot_state_service_pb2_grpc.add_RobotStateServiceServicer_to_server(RobotStateServicer(state), server)
    robot_command_service_pb2_grpc.add_RobotCommandServiceServicer_to_server(RobotCommandServicer(state), server)
    robot_id_service_pb2_grpc.add_RobotIdServiceServicer_to_server(RobotIdServicer(), server)

    creds = grpc.ssl_server_credentials([(key, cert)])
    server.add_secure_port(f'{host}:{port}', creds)
    server.start()

    original_stop = server.stop

    def stop(grace):
        ticker_stop.set()
        admin_httpd.shutdown()
        return original_stop(grace)

    server.stop = stop
    return server, state


if __name__ == '__main__':
    port = int(os.environ.get('BOSDYN_MOCK_PORT', 4443))
    admin_port = int(os.environ.get('BOSDYN_MOCK_ADMIN_PORT', 4444))
    server, state = serve(port=port, admin_port=admin_port)
    print(f'bosdyn-protocol mock Spot listening on {port} (cert: {CERT_PATH})')
    print(f'admin (non-bosdyn) reset endpoint listening on {admin_port}')
    try:
        server.wait_for_termination()
    except KeyboardInterrupt:
        server.stop(0)
