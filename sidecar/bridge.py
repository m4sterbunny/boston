"""Thin HTTP bridge so spot/lib/device-client.js's existing contract does not
change when the real bosdyn-client sidecar replaces the plain JS mock behind
it: GET /v1/state, POST /v1/move-to, /v1/stop, /v1/stand, /v1/sit map onto
SpotAdapter in spot_adapter.py. Everything above the device-client boundary
(contract, Worker, Gateway, dashboard) is unaffected by this swap.
"""

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from spot_adapter import AdapterConfig, SafetyError, SpotAdapter

adapter = SpotAdapter(AdapterConfig(
    hostname=os.environ.get('SPOT_HOST', '127.0.0.1'),
    port=int(os.environ.get('SPOT_PORT', '4443')),
    admin_port=int(os.environ.get('SPOT_ADMIN_PORT', '4444')),
    physical_motion_enabled=os.environ.get('SPOT_PHYSICAL_MOTION_ENABLED', 'false').lower() == 'true',
))

_ROUTES = {
    '/v1/move-to': 'moveTo', '/v1/stop': 'stop', '/v1/stand': 'stand', '/v1/sit': 'sit',
    '/v1/pause': 'pause', '/v1/resume': 'resume', '/v1/reset': 'reset',
}
# stop/pause/resume/reset are standalone SpotAdapter methods (no params, and
# reset() deliberately bypasses establish_control's lease gate - it's
# administrative, not a motion command); moveTo is the only one routed
# through dispatch_bounded_command's param validation.
_DIRECT_METHODS = {'stop', 'pause', 'resume', 'reset'}


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body):
        payload = json.dumps(body).encode('utf-8')
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _read_body(self):
        length = int(self.headers.get('content-length', 0))
        raw = self.rfile.read(length) if length else b''
        return json.loads(raw) if raw else {}

    def do_GET(self):
        if self.path != '/v1/state':
            return self._send(404, {'ok': False, 'error': 'ERR_NOT_FOUND'})
        try:
            return self._send(200, adapter.read_state())
        except SafetyError as err:
            return self._send(409, {'ok': False, 'error': err.code})
        except Exception as err:  # device/transport failure - never a bare crash to the caller
            return self._send(502, {'ok': False, 'error': f'ERR_DEVICE_CALL_FAILED: {err}'})

    def do_POST(self):
        name = _ROUTES.get(self.path)
        if not name:
            return self._send(404, {'ok': False, 'error': 'ERR_NOT_FOUND'})
        try:
            params = self._read_body()
            result = getattr(adapter, name)() if name in _DIRECT_METHODS else adapter.dispatch_bounded_command(name, params)
            return self._send(200, result)
        except SafetyError as err:
            return self._send(409, {'ok': False, 'error': err.code})
        except Exception as err:
            return self._send(502, {'ok': False, 'error': f'ERR_DEVICE_CALL_FAILED: {err}'})

    def log_message(self, format, *args):
        pass  # quiet by default for the demo; wire real logging for a deployment


if __name__ == '__main__':
    port = int(os.environ.get('BRIDGE_PORT', '4210'))
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print(f'Spot sidecar HTTP bridge listening on http://127.0.0.1:{port}')
    server.serve_forever()
