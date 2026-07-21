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
- `ui/apps/boston-dashboard` (inside the `mdk-prv` submodule, not committed to this repo) was
  scaffolded with `mdk-prv/ui`'s own `mdk-ui-cli` (`mdk-ui create --template mdk-ui-shell`), and its
  `Robot` page uses new hooks/factories added directly to `@tetherto/mdk-ui-foundation` and
  `@tetherto/mdk-react-adapter` in that submodule (see the `feat/boston-dashboard-demo` commit on
  `fork-mdk-prv`, not this repo's history).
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
