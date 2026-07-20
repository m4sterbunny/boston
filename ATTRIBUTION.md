# Attribution

This proof of concept adapts the Worker-contract shape and test/bootstrap conventions from the local MDK fork at `../fork-mdk-prv`.

- `references/mdk-worker-contract.schema.json` is copied from `backend/core/mdk-worker/mdk-contract.schema.json`.
- The layout is informed by `backend/workers/samples/demo-worker` and `examples/backend/mdk-plugin-e2e`.
- The POC deliberately does not copy the MDK runtime. Its small in-memory control-plane implementation makes the required safety and routing invariants executable before it is wired to MDK packages.
