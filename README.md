# Boston Robot Control Proof of Concept

This standalone proof demonstrates an MDK-style, fail-closed control path for a moving Boston Dynamics Spot-like robot:

```
dashboard / API -> Gateway (JWT/RBAC + approval) -> Kernel controller -> Worker -> mock robot / Spot adapter
```

The Gateway is the only public command entry point. Kernel is the only caller accepted by the Worker. Any unknown, stale, malformed, unsafe, unauthorised, or disconnected condition rejects movement; active mock movement stops on safety loss or command expiry.

## Run

Requires Node 20 or later; no package installation is needed.

```sh
npm start
# in another terminal
npm run demo
```

Open `http://127.0.0.1:3210` to use the dashboard. Development tokens are `viewer-demo`, `pilot-demo`, and `approver-demo`; they map to the three RBAC roles and are intentionally not a production authentication mechanism.

```sh
npm test
```

## Contract and safety model

[`spot/mdk-contract.json`](spot/mdk-contract.json) declares robot telemetry and bounded commands. The mock refuses direct Gateway callers and accepts only `kernel`; Gateway queues pilot requests, and an approver must release each action before Kernel dispatches it.

Motion requires `OK` health, a clear E-stop, a valid lease, motor power, fresh telemetry, Kernel availability, and a live non-expired command. Gateway re-checks safety immediately before dispatch and never retries an uncertain motion request.

## Physical Spot target

[`sidecar/spot_adapter.py`](sidecar/spot_adapter.py) is a deliberately disabled SDK boundary, not a robot controller. Before physical movement is enabled, provide a compatible SDK target, credentials, network access, a trained on-site safety operator, a verified E-stop, a valid body lease, and a supervised low-speed acceptance test. The sidecar—not the browser or Gateway—must own SDK authentication, time synchronization, lease retention, E-stop readiness, bounded command execution, and safe stop behavior.

## Repository setup

The repository is initialized with `origin` set to `git@github.com:m4sterbunny/boston.git`. MDK source attribution and the copied schema are recorded in [ATTRIBUTION.md](ATTRIBUTION.md).

For a precise implementation status and the remaining MDK integration work, see [HANDOFF.md](HANDOFF.md).

## Implemented plan

- **Repository setup:** a standalone Node project, MDK contract schema reference, explicit attribution, a robot-specific Worker contract, mock, API demo, and browser dashboard live in this repository.
- **Control path:** the Gateway validates role and approval, Kernel alone invokes Worker commands, and the Worker rejects every caller other than Kernel. No browser route or API route dispatches movement directly.
- **Roles:** `robot_viewer` reads state; `robot_pilot` submits an action; `robot_approver` approves or rejects it.
- **Fail-closed behavior:** missing Kernel, stale telemetry, invalid lease, active E-stop, non-OK health, motor-power loss, malformed movement parameters, direct caller, and command expiry all block or stop motion.
- **Verification:** unit tests cover RBAC, approval, Kernel-only routing, stale telemetry, Kernel loss, direct-call rejection, and expiry. The local API demo covers viewer read, pilot submission, approval, and movement dispatch.
- **Physical target:** the Python sidecar remains disabled. Enable physical movement only after the supervised safety and access gates in the section above are complete.
