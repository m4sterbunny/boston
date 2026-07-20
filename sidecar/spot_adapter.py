"""Boston Dynamics SDK adapter boundary.

This module is intentionally not an executable robot controller.  Physical mobility is
disabled until a supervised safety acceptance has been completed.  The eventual service
will expose only these narrow operations to the Node Worker: read_state, establish_control,
dispatch_bounded_command, and stop.  It must own Spot authentication, time sync, lease
keep-alives, E-stop readiness, and command-expiry enforcement.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class AdapterConfig:
    hostname: str
    physical_motion_enabled: bool = False


class SpotAdapter:
    def __init__(self, config: AdapterConfig):
        self.config = config

    def read_state(self):
        raise NotImplementedError("Install the Boston Dynamics SDK and configure a supervised target first")

    def dispatch_bounded_command(self, command):
        if not self.config.physical_motion_enabled:
            raise PermissionError("ERR_PHYSICAL_MOTION_DISABLED")
        raise NotImplementedError("Safety acceptance is required before SDK dispatch is implemented")

    def stop(self):
        # The completed implementation will issue the safest available stop/power transition.
        return {"accepted": False, "reason": "ERR_PHYSICAL_MOTION_DISABLED"}
