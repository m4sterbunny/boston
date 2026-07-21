"""Self-signed TLS material for the mock server.

Real bosdyn-client always connects over a secure gRPC channel (see
Robot.ensure_secure_channel), so a protocol-compatible mock needs real TLS,
not an insecure channel. sdk.create_robot(..., cert_resource_glob=<cert.pem>)
is the documented hook for trusting a robot other than the one whose cert
ships inside the SDK - this generates that cert once and reuses it.
"""

import os
import subprocess

CERT_DIR = os.path.join(os.path.dirname(__file__), 'certs')
CERT_PATH = os.path.join(CERT_DIR, 'mock-robot-cert.pem')
KEY_PATH = os.path.join(CERT_DIR, 'mock-robot-key.pem')


def ensure_cert(common_name='127.0.0.1'):
    if os.path.isfile(CERT_PATH) and os.path.isfile(KEY_PATH):
        with open(CERT_PATH, 'rb') as f:
            cert = f.read()
        with open(KEY_PATH, 'rb') as f:
            key = f.read()
        return cert, key

    os.makedirs(CERT_DIR, exist_ok=True)
    # bosdyn-client resolves every non-bootstrap service (lease, time-sync,
    # robot-state, robot-command, ...) to a directory-assigned "authority"
    # string and sets it as the gRPC SNI/ssl_target_name_override - and its
    # own hardcoded bootstrap authorities (auth.spot.robot, api.spot.robot,
    # id.spot.robot) follow the same *.spot.robot shape. One wildcard SAN
    # covers both, as long as this mock's own directory entries use the same
    # suffix (see server.py's SERVICES list).
    subprocess.run([
        'openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', KEY_PATH, '-out', CERT_PATH, '-days', '3650',
        '-subj', f'/CN={common_name}',
        '-addext', f'subjectAltName=DNS:{common_name},DNS:*.spot.robot,IP:127.0.0.1'
    ], check=True, capture_output=True)

    with open(CERT_PATH, 'rb') as f:
        cert = f.read()
    with open(KEY_PATH, 'rb') as f:
        key = f.read()
    return cert, key
