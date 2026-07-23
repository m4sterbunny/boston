# Boston Robot Control on real MDK

MDK controlling a Boston-Dynamics-Spot-like robot through a fail-closed, approval-gated control
path — built on the real MDK stack (Worker/Kernel/Gateway/RBAC/dashboard), not a simulation of it.

```
mdk-ui dashboard -> real Gateway (OAuth + RBAC) -> real Kernel -> real WorkerRuntime -> sidecar (real bosdyn-client SDK) -> bosdyn-protocol mock / real Spot
```
> 1. spot/plugin/index.js:8 require ('../mdk-contract.json') and puts it in the plugin object as contract, alongside dir (for resolving handler paths) and connect (device-client factory).
> 2. That plugin object is handed to WorkerRuntime from @tetherto/mdk-worker — specifically mdk-prv/backend/core/mdk-worker/lib/plugin-loader.js:26-39, which validates plugin.contract (must have metadata/capabilities) and eagerly require()s every telemetry/command handler file the contract declares under spot/plugin/src/telemetry/* and spot/plugin/src/commands/*.
> 3. spot/host/index.js's startSpotWorker() is what actually constructs that WorkerRuntime(plugin, {...}) and calls runtime.start() — this is the process boundary where the contract gets "activated" and registered with Kernel.
> 4. Two entry points call startSpotWorker:
>  - node spot/host/run-live.js (via npm run worker:live) — standalone Worker only.
>  - gateway/host.js's startBostonGateway() (line 32) — boots Kernel + Worker + Gateway together; this is what my dev-gateway.js launcher and npm run mock/gateway/host.js demo path use.
> 5. Separately, gateway/host.js:44 also calls spotPlugin.connect() directly (bypassing WorkerRuntime/Kernel entirely) to back the demo-only robot.demo.* write routes — same contract-derived command handlers, second connection.

> So in this demo, mdk-contract.json got loaded when dev-gateway.js called startBostonGateway(), which built WorkerRuntime(plugin, ...) for the real Kernel-registered Worker and a second direct spotPlugin.connect() for the chat/demo dispatch path.

See [HANDOFF.md](HANDOFF.md) for exactly what's real and verified vs. still open, and
[ATTRIBUTION.md](ATTRIBUTION.md) for how this depends on the `mdk-prv` submodule.

## Run it

Requires Node ≥24 and Python 3.9+. `mdk-prv` is a git submodule pinned to a commit on
`m4sterbunny/fork-mdk-prv`'s `feat/boston-dashboard-demo` branch (see `package.json`'s `file:`
dependencies) — clone with `--recurse-submodules`, or run `git submodule update --init` after a
plain clone.

```sh
git clone --recurse-submodules <this-repo>
npm install                 # links @tetherto/mdk-worker/mdk/mdk-client to ./mdk-prv
npm test                    # Node tests: plugin contract, fail-closed invariants, RBAC/Gateway
npm run test:python         # Python tests: bosdyn-mock fail-closed invariants
```

Real Worker registered with a real Kernel, telemetry pulled through the real client:

```sh
npm run worker:live
```

Real bosdyn protocol stack (mock Spot + real `bosdyn-client` sidecar), then the Node Worker pointed
at it instead of the plain JS mock:

```sh
python3 -m venv sidecar/.venv && source sidecar/.venv/bin/activate
pip install -r sidecar/requirements.txt
npm run bosdyn-mock &                                    # real gRPC Auth/Lease/RobotState/RobotCommand
npm run sidecar &                                         # real bosdyn-client, HTTP bridge on :4210
SPOT_BACKEND=sidecar SPOT_BASE_URL=http://127.0.0.1:4210 node spot/host/run-live.js
```

Real Gateway (RBAC-gated, real OAuth pipeline) with the real Worker behind it — see
`tests/gateway-integration.test.js` for how to mint a local test token without live Google OAuth:

```sh
node gateway/host.js       # boots Kernel + Worker + Gateway on :3210
```

Dashboard: scaffolded via `mdk-ui` inside the `mdk-prv` submodule — `mdk-prv/ui/apps/boston-dashboard`.
See that app's own `README.md`/`.env.example` for `npm run dev`.

## Roles and safety model

`robot_viewer` reads state; `robot_pilot` submits a motion action; `robot_approver` votes on it —
real MDK roles added to `mdk-prv`'s `auth.config.json.example`, not custom RBAC. Any
`@tether.io` Google login auto-provisions as `robot_viewer` on first sign-in (see
`AuthLib._autoProvisionByDomain` in the `mdk-prv` submodule).

[`spot/mdk-contract.json`](spot/mdk-contract.json) declares robot telemetry and bounded commands
using MDK's real Worker contract schema. Motion requires `OK` health, a clear e-stop, a valid
lease, motor power, and a live non-expired command — enforced in `spot/bosdyn-mock/state.py`
(mock) and mirrored by the real `bosdyn-client` sidecar once pointed at real hardware. The Worker
never accepts a caller other than Kernel; Gateway re-checks safety at dispatch and never retries an
uncertain motion write.

## Physical Spot target

[`sidecar/spot_adapter.py`](sidecar/spot_adapter.py) is a real `bosdyn-client` SDK boundary, not a
disabled stub — but `physical_motion_enabled` still gates all motion against any non-mock hostname.
Before enabling it: a compatible SDK target, credentials, network access, a trained on-site safety
operator, a verified e-stop, a valid body lease, and a supervised low-speed acceptance test are all
still required, exactly as originally scoped. Retargeting the sidecar at real hardware is a
hostname/credential/cert change only — the code itself does not change.
