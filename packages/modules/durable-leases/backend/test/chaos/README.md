# Lease chaos tests

These tests run several real mains as separate processes on one Postgres database, apply faults, and check the lease guarantees on the recorded history. They are not part of `pnpm test` and not part of CI.

## Run

From the repository root, with Docker running. The turbo task builds `@n8n/db` and the other dependencies first:

```
pnpm turbo run test:chaos --filter=@n8n/backend-module-durable-leases                     # shortened timings, scenarios in parallel
CHAOS_PROFILE=gate pnpm turbo run test:chaos --filter=@n8n/backend-module-durable-leases  # the engine settings that ship, scenarios one by one
pnpm turbo run test:chaos --filter=@n8n/backend-module-durable-leases -- -t "freeze"      # the scenarios whose name contains "freeze"
```

On Colima, also set `DOCKER_HOST=unix://$HOME/.colima/default/docker.sock` and `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock`.

## Add a scenario

Add an entry to `scenarios` in `scenarios.ts`. Use a fault kind from `Step` in `types.ts`, and name the effect that the fault must have. Each scenario must have no violations, its effect, full recovery, and no crashed main.

## Add a fault kind

1. Add a variant to `Step` in `types.ts`.
2. Add a branch for it to `play()` in `runner.ts`, and a method that applies the fault and records a `FaultEvent`.
3. Add its effect to `Effect` in `types.ts` and a block for it to `missingEffect` in `runner.ts`.
4. Add a scenario to `scenarios.ts`.

Check these special cases:

- A fault that stops the whole Postgres container, such as `docker pause`, stops every scenario that runs at the same time. Run its scenario after the parallel group.
- A SQLite scenario needs a second database type in `runner.ts` and a SQLite template in `global-setup.ts`.

## Show that the scenario can fail

In the PR, break the engine feature that the new scenario tests, for example remove the fence bound from `isHeld`. Show that the scenario fails in 5 of 5 runs, and that it passes in 5 of 5 runs without the change. A scenario that passes on a broken engine tests nothing.
