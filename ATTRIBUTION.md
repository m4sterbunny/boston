# Attribution

This project integrates with the real MDK stack via a git submodule at `mdk-prv`
(`git@github.com:m4sterbunny/fork-mdk-prv.git`, forked from `tetherto/mdk-prv`, pinned to the
`feat/boston-dashboard-demo` branch) — not a copy or a reimplementation. `package.json`'s
`file:mdk-prv/backend/core/*` dependencies point directly at that submodule checkout, so
`git clone --recurse-submodules` gets every clone the exact same pinned commit.

- `spot/plugin/`, `spot/mdk-contract.json`, and `spot/host/` follow the real Worker Plugin shape
  documented in `mdk-prv/docs/guides/workers/build-a-worker.md` and
  `docs/guides/workers/test-a-worker.md`, and are loaded by the real
  `@tetherto/mdk-worker`'s `WorkerRuntime`/`loadPlugin` — not a copied schema.
- `gateway-plugin/` follows the real Gateway route-plugin manifest format from
  `mdk-prv/backend/core/plugins/site-hashrate` and `examples/backend/mdk-plugin-e2e/gateway-plugin`.
- `ui/apps/boston-dashboard` (inside the `mdk-prv` submodule, not committed to this repo —
  submodules are pointers, not copies, so this app's source only exists in `fork-mdk-prv`'s own
  history) was scaffolded with `mdk-prv/ui`'s own `mdk-ui-cli` (`mdk-ui create --template
  mdk-ui-shell`). Its `Robot` page uses new hooks/factories added directly to
  `@tetherto/mdk-ui-foundation` and `@tetherto/mdk-react-adapter` in that submodule, across two
  commits on `fork-mdk-prv`'s `feat/boston-dashboard-demo` branch: `17a4399e` (the scaffold plus
  read-only telemetry via `robotStateQuery`/`useRobotState`) and `1e7e718b` (the demo write path and
  chat — `useRobotDemoControls`/`useRobotChat` and the `robot/` devkit components). Both are pushed,
  and `mdk-prv`'s checked-out commit in this repo is pinned to the latter — this is what makes
  `git clone --recurse-submodules` reproduce the dashboard in full rather than a stale subset of it.
  (This pairing is easy to get wrong in the other direction: submodule-side edits made while working
  locally don't exist anywhere else until they're committed *and pushed* inside `mdk-prv` — a clean
  `git status` in this outer repo only means the pointer moved, not that the pointed-to commit
  contains everything the working tree had. Verify with `git -C mdk-prv status` before assuming the
  dashboard is shareable.)
- `mdk-prv/backend/core/gateway` itself gained a small, generic addition as part of this project:
  domain-based OAuth auto-provisioning (`autoProvisionDomains` in `auth.config.json.example`,
  `AuthLib._autoProvisionByDomain` in `workers/lib/auth.js`) and the `robot_viewer`/`robot_pilot`/
  `robot_approver` roles + `robot` permission. These are reusable MDK-core changes, not
  boston-specific hacks — see the same `feat/boston-dashboard-demo` commit.

`spot/bosdyn-mock/` implements the real `bosdyn-api` gRPC service surface (Auth, Directory,
TimeSync, Lease, RobotState, RobotCommand, RobotId) against Boston Dynamics' public `.proto`
message types (via the `bosdyn-api`/`bosdyn-client` PyPI packages), so the unmodified real
`bosdyn-client` SDK in `sidecar/spot_adapter.py` connects to it exactly as it would to physical
hardware. See `HANDOFF.md` for what this mock does and does not cover.
