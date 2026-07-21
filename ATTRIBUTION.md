# Attribution

This project integrates with the real MDK stack checked out locally at `../../mdk-prv`
(`git@github.com:m4sterbunny/fork-mdk-prv.git`, forked from `tetherto/mdk-prv`) — not a copy
or a reimplementation. `package.json`'s `file:../../mdk-prv/backend/core/*` dependencies point
directly at that checkout.

- `spot/plugin/`, `spot/mdk-contract.json`, and `spot/host/` follow the real Worker Plugin shape
  documented in `mdk-prv/docs/guides/workers/build-a-worker.md` and
  `docs/guides/workers/test-a-worker.md`, and are loaded by the real
  `@tetherto/mdk-worker`'s `WorkerRuntime`/`loadPlugin` — not a copied schema.
- `gateway-plugin/` follows the real Gateway route-plugin manifest format from
  `mdk-prv/backend/core/plugins/site-hashrate` and `examples/backend/mdk-plugin-e2e/gateway-plugin`.
- `ui/apps/boston-dashboard` (inside the `mdk-prv` checkout, not this repo) was scaffolded with
  `mdk-prv/ui`'s own `mdk-ui-cli` (`mdk-ui create --template mdk-ui-shell`), and its `Robot` page
  uses new hooks/factories added directly to `@tetherto/mdk-ui-foundation` and
  `@tetherto/mdk-react-adapter` in that checkout (see mdk-prv's own git history for those changes,
  not this repo's).
- `mdk-prv/backend/core/gateway` itself gained a small, generic addition as part of this project:
  domain-based OAuth auto-provisioning (`autoProvisionDomains` in `auth.config.json.example`,
  `AuthLib._autoProvisionByDomain` in `workers/lib/auth.js`) and the `robot_viewer`/`robot_pilot`/
  `robot_approver` roles + `robot` permission. These are reusable MDK-core changes, not
  boston-specific hacks — see that repo's own commit history.

`spot/bosdyn-mock/` implements the real `bosdyn-api` gRPC service surface (Auth, Directory,
TimeSync, Lease, RobotState, RobotCommand, RobotId) against Boston Dynamics' public `.proto`
message types (via the `bosdyn-api`/`bosdyn-client` PyPI packages), so the unmodified real
`bosdyn-client` SDK in `sidecar/spot_adapter.py` connects to it exactly as it would to physical
hardware. See `HANDOFF.md` for what this mock does and does not cover.
