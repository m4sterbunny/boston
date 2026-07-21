# Handoff: Boston Robot Control on real MDK

## Current state

This is no longer a standalone proof of concept. Every layer below is real MDK — the actual
`WorkerRuntime`, the actual Kernel, the actual Gateway, the actual RBAC/OAuth pipeline, the actual
`mdk-ui` toolkit — checked out locally at `../../mdk-prv` and depended on via `file:` links (see
`package.json`, `ATTRIBUTION.md`). Nothing here is a re-implementation of MDK concepts; the small
amount of custom code that remains (`src/control-plane.js`, `src/server.js`, `src/mock-robot.js`,
`web/index.html`) is the **original, now-superseded** in-memory proof and can be deleted once the
real stack fully replaces it (see "Retire the old POC" below).

### Verified, end to end, with real running processes

1. **mdk-prv core** (`../../mdk-prv/backend/core/gateway`): added `robot_viewer`/`robot_pilot`/
   `robot_approver` roles, a `robot` permission, and generic domain-based OAuth auto-provisioning
   (`autoProvisionDomains`) to `auth.config.json.example` + `workers/lib/auth.js`. 991 existing
   gateway unit tests plus 3 new ones pass.
2. **Real Worker** (`spot/host/index.js`, `spot/host/run-live.js`): the actual `WorkerRuntime` from
   `@tetherto/mdk-worker` hosts `spot/plugin/` (contract, telemetry/command handlers unchanged from
   the original POC — they already matched the real plugin shape), registers with a real Kernel via
   `kernel.registerWorker()`, reaches `READY`, and serves a real telemetry pull through
   `createMdkClient`. `npm run worker:live` runs this end to end.
3. **Real bosdyn protocol** (`spot/bosdyn-mock/`, `sidecar/`): `spot/bosdyn-mock/server.py`
   implements the real `bosdyn-api` gRPC services (Auth, Directory, TimeSync, Lease, RobotState,
   RobotCommand, RobotId) against real Boston Dynamics `.proto` types, over a real TLS gRPC
   connection. `sidecar/spot_adapter.py` is the real `bosdyn-client` Python SDK — unmodified,
   pointed at this mock via `cert_resource_glob` + a non-default port override. It authenticates,
   time-syncs, acquires a real epoch/sequence-checked lease, issues real `RobotCommand` calls
   (stand/sit/stop/SE2 trajectory), and reads live pose/velocity back through the real
   `RobotState.kinematic_state.transforms_snapshot`. `sidecar/bridge.py` exposes this over the same
   `/v1/*` HTTP shape `spot/lib/device-client.js` already expected, so nothing above that boundary
   changed. 9 Python unit tests (`npm run test:python`) cover the same fail-closed invariants
   (lease loss, e-stop, expiry, bounded params) the original JS mock had.
4. **Real Gateway** (`gateway/host.js`, `gateway-plugin/`): the actual `startGateway()` from
   `@tetherto/mdk`, with real OAuth (`noAuth: false`), boots a `robot.state` route
   (`GET /api/robot/state`, no `permissions` array — see below) alongside the real Kernel/Worker
   from #2. `tests/gateway-integration.test.js` mints real tokens through the real
   `AuthLib`/`authCallbackHandler` pipeline and confirms: any authenticated user can read state;
   `robot_viewer` is rejected from `/auth/actions/voting` with `ERR_WRITE_PERM_REQUIRED`;
   `robot_pilot` passes that same gate.
5. **Real dashboard** (in `mdk-prv/ui/apps/boston-dashboard`, scaffolded via `mdk-ui create`): a
   `Robot` page built on new `robotStateQuery`/`useRobotState` additions to
   `@tetherto/mdk-ui-foundation`/`@tetherto/mdk-react-adapter`, polling `/api/robot/state` every
   1s. Typechecks clean across `ui-foundation`, `react-adapter`, and the app; production `vite
   build` succeeds; **browser-verified with Playwright** — signed in with a real minted
   `robot_viewer` token, the `Robot` page renders live health/power/e-stop/lease/battery/pose/
   velocity/active-command from the real Gateway → Kernel → Worker → mock chain.

   The scaffolded `mdk-ui-shell` template's default header stats (hashrate/power/efficiency/miners)
   and pre-seeded Dashboard/Alerts/Pool Manager/Site Overview/Explorer pages were **removed** from
   `App.tsx`/`routes.ts`/`router.tsx` — those call miner/pool/site-scoped endpoints the
   robot-only roles have no permission for, and the resulting 401s made `useTokenPolling` treat the
   session as dead and sign the user back out. `robot` is now the only route and the index
   redirect's target.

   **Local-dev gotcha worth keeping in mind**: MDK's auth tokens are IP-bound (`resolveToken(token,
   ips)`), and Vite's dev proxy (`vite.config.ts`'s `/auth`, `/api` etc. → `http://localhost:3000`)
   resolves `localhost` to `::1` on this machine, while a token minted with `ip: '127.0.0.1'` (e.g.
   via `authCallbackHandler('google', { ip: '127.0.0.1' })` in a manual test-token script) will
   fail with a bare `ERR_AUTH_FAIL` when used through that proxy. Mint test tokens with
   `ip: '::1'` (or navigate the dashboard via `127.0.0.1` if the dev server is actually listening on
   that interface — this one wasn't) to match what the backend will actually see.

### Known, documented gap: write-action dispatch

`/auth/actions/voting` and `.../vote` go through Gateway's legacy `dataProxy`/`net_r0` RPC bridge
(`mdk-prv/backend/core/gateway/workers/lib/data.proxy.js`), which is **always** in "RPC mode"
(`ctx.isRpcMode` defaults `true`; `startGateway()` has no option to disable it) and expects a real
`hp-svc-facs-net` listener on the Kernel side, configured via `common.json`'s `orks`/`kernels` map.
This is a different, heavier piece of infrastructure than the lightweight `getKernel()`/
`WorkerRuntime` path used everywhere else in this project, and it is **not** covered by
`docs/guides/workers/test-a-worker.md` or `examples/backend/mdk-plugin-e2e` — those only exercise
Worker registration and telemetry pull.

Concretely: the write-permission *gate* is real and verified (`robot_viewer` correctly blocked,
`robot_pilot` correctly passes). The Worker-side approval declaration is also real and verified
directly (`spot/host/index.js`'s `ActionsService` whitelists `moveTo`/`stand`/`sit`/`stop` at
`reqVotes: 1`, confirmed by sending it a raw `write.calls.request` envelope). What is **not**
verified is an approver's vote actually reaching the Worker through Gateway's legacy RPC path,
because that path silently no-ops without the net-facility listener configured. Next step: stand up
a real Kernel `net`-facility listener (the "full-site"-style deployment, not the lightweight
`getKernel()` helper) and point `common.json`'s `orks`/`kernels` map at it.

### Boston Dynamics protocol mock — scope decisions

`spot/bosdyn-mock/server.py` deliberately does **not** implement `EstopService` or `PowerService`.
`RobotCommandServicer` enforces e-stop/motor-power state directly from the shared
`RobotSafetyState` model instead of requiring the full separate e-stop keepalive protocol real Spot
uses. This keeps the mock tractable while the services that matter for "drive it via the real
Boston Dynamics API" (Auth, Lease, RobotState, RobotCommand) are genuinely real. `TimeSyncServicer`
always returns `STATUS_OK` with zero clock skew on the first round trip — correct for a same-host
mock, not representative of real network jitter.

### Physical Spot target

Unchanged in spirit from the original plan: nothing here has touched physical hardware.
`sidecar/spot_adapter.py`'s `AdapterConfig.physical_motion_enabled` still gates `moveTo` against
any non-mock hostname, and `dispatch_bounded_command` raises `ERR_PHYSICAL_MOTION_DISABLED` unless
explicitly enabled. The real `bosdyn-client` code now underneath that gate means retargeting it at
a real Spot is a hostname/credential/cert change only, per the module's own docstring — but that
change should not be made without a supervised low-speed acceptance run (e-stop, lease loss, comms
loss, expired command, safe stop) and a trained on-site operator, exactly as originally scoped.

## Open items

1. **Wire the legacy net-RPC bridge** so approved actions actually dispatch (see above) — the
   bigger, separate piece of infrastructure this pass didn't attempt.
2. **Write/approve UI.** The dashboard's `Robot` page is deliberately read-only for now — wiring
   `useDeviceAction`/`useSubmitPendingActions`/`useVoteOnAction` and the shared `ActionsSidebar` (no
   new UI pattern needed; Pool Manager already uses exactly this) only makes sense once #1 is done,
   otherwise the UI would let a pilot submit an action that can never actually complete.
3. **Retire the old POC.** `src/control-plane.js`, `src/server.js`, `src/mock-robot.js`,
   `web/index.html`, `config/roles.json`, and `scripts/api-demo.js` are the original in-memory
   proof and are superseded by the real stack above. `tests/control-plane.test.js` still covers
   useful fail-closed invariants worth preserving (port them to exercise the real `RobotSafetyState`
   / bosdyn-mock stack instead) before deleting the rest.
