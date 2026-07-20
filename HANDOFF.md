# Handoff: Boston Robot Control POC

## Current state

The repository contains a runnable, dependency-free proof of the safety and authorization model. `npm test` passes six tests; the local API demonstration was also run successfully. The project is an uncommitted Git repository on `main` with `origin` set to `git@github.com:m4sterbunny/boston.git`.

### Verified

- In-memory control path is enforced: browser/API → Gateway role check and action queue → approver vote → Kernel controller → `MockRobot`.
- A viewer cannot submit, a pilot cannot approve, and `MockRobot` rejects non-Kernel callers.
- The mock stops/fails closed for stale telemetry, Kernel unavailability, unsafe state, and command expiry.
- [`spot/mdk-contract.json`](spot/mdk-contract.json) now has a handler path for every telemetry and command capability.
- [`spot/plugin/index.js`](spot/plugin/index.js) now exports the documented MDK Worker Plugin shape: `{ contract, dir, connect }`.
- The dashboard is intentionally thin: it only renders Gateway API data and submits/votes on actions; it does not make hardware calls.
- The Python Spot adapter is disabled by default and performs no physical motion.

## Outstanding implementation work

### 1. Complete the Worker against the documented MDK runtime

The plugin has the right static shape but is **not yet hosted on a real `WorkerRuntime`**.

- Add `host/index.js` and `host/run-live.js` following `fork-mdk-prv/docs/guides/workers/test-a-worker.md`.
- Add `@tetherto/mdk` as the documented Git dependency, install its backend core dependencies, create `WorkerRuntime(plugin, { workerId, devices })`, register it directly with Kernel, wait for `READY`, and verify telemetry with `createMdkClient`.
- Replace the current custom `KernelController` execution path with the corresponding MDK client/Kernel command dispatch. Preserve its fail-closed checks; do not make Gateway call the Worker directly.
- Add an integration test proving the registered Worker reaches `READY` and serves a telemetry pull through Kernel.

### 2. Finish the standalone vendor-native mock

The Worker device client expects a vendor-native HTTP service at `/v1/state`, `/v1/move-to`, `/v1/stop`, `/v1/stand`, and `/v1/sit`; that server has not yet been added.

- Implement `spot/mock/server.js` with those routes, backed by `src/mock-robot.js` or a clean extracted model.
- Add plugin-only tests that run the HTTP mock, call `plugin.connect()`, invoke each handler directly, and assert type/range validation and fail-closed errors.
- Add finite request timeouts and test that motion writes are never automatically retried.

### 3. Replace the custom demo Gateway with MDK Gateway integration

- Implement a Gateway plugin or authenticated routes using the MDK plugin adapter so permissions are declared at the route layer.
- Add `robot:r`, `robot:submit`, and `robot:approve` permissions to the Gateway auth configuration; map the three existing demo roles to these permissions.
- Use MDK’s existing approval-gated actions flow for pilot submissions and approver voting. The current in-memory `Gateway` class is an executable specification, not the final integration.
- Ensure control-plane restart and lost Kernel connectivity create no new commands and cause the Worker-side expiry/stop behavior.

### 4. Rebuild the dashboard with the MDK UI toolkit

The current [`web/index.html`](web/index.html) is a deliberately thin HTML proof, not an MDK dashboard.

- Follow `fork-mdk-prv/ui/AGENTS.md`: scaffold a Vite/React consumer app via `mdk-ui`; inspect the installed component/hook manifests before choosing components.
- Keep components render-only. Put Gateway API queries, permission-derived capabilities, polling, unit shaping, and action mutations in `@tetherto/mdk-react-adapter` hooks; state/query contracts belong in `@tetherto/mdk-ui-foundation`.
- Use the approved action hooks/queue pattern for submit, approve, reject, and cancellation. Disable UI controls for unknown/unsafe state as defense in depth only.
- Add a focused dashboard test for viewer/pilot/approver behavior and stale/unsafe states.

### 5. Boston Dynamics SDK adapter and physical safety gate

- Implement the Python sidecar only after network access, a compatible Spot target or simulator, credentials, and a trained on-site safety operator are supplied.
- The sidecar must own SDK authentication, time synchronization, body lease acquire/retain/return, E-stop readiness, bounded command validity, state polling, and safest-available stop/power behavior.
- Do not enable `physical_motion_enabled` until a supervised low-speed acceptance run verifies E-stop, lease loss, communications loss, expired command, and safe stop behavior.

## Suggested next command sequence

1. Implement the standalone HTTP mock and plugin-only tests.
2. Add the real WorkerRuntime host and direct Kernel registration test.
3. Migrate the custom Gateway flow to Gateway plugin + MDK action approval.
4. Scaffold the MDK React dashboard and connect adapter hooks.
5. Integrate the disabled SDK sidecar with a simulator, then evaluate supervised hardware acceptance.
