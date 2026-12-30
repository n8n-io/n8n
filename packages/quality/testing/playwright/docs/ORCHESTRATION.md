# Custom Test Orchestration

Fixture-pool-aware test distribution across CI shards.

## PR scheduling

Janitor selects the specs in n8n. Playwright lists the runnable files and fixture pools.
The matrix job removes quarantined files. It sends DevHub the selected files, their
fixture pools, and available Currents durations and flake rates. Live measurements
for a file take precedence over the checked-in snapshot.
If no specs match, the job skips E2E. The `force-e2e` label requests the full suite
for an empty selection. It does not expand a nonempty selection.

DevHub chooses up to 40 runners. Each runner uses one Playwright process and claims
batches from the same queue. Compatible batches reuse the worker and container stack.
The pnpm patch for Playwright 1.66.0 adds `testRun.setShardProvider` and `testRun.workerKey`.
It comes from a source build of Microsoft Playwright at `3c14ce782706e0a5c474a7034e5eafbd4fe0b7a4`.
The provider returns whole test groups after Playwright finishes immediate retries.
It names each pool after the first file in sorted order. Worker keys are local to a run.
Run `scripts/scheduled-playwright.test.mjs` before you update Playwright.

Currents needs a fixed suite. Each runner buffers reporter events and sends them to one
Currents reporter after its last claim. A process crash can lose unsent results.
Keep attachment files until reporting finishes.

At the end of each batch, the runner logs the claim time and the Playwright worker
index. Compare `worker=reused`, `worker=pool-change` and `worker=restarted` with
`Stack ready` to separate queue latency from container startup.

The final runner log reports attempt time (`testMs`) and time between attempts (`gapMs`).
The latter is the sum of gaps on the same worker (`warmGapMs`) and gaps between workers
(`workerChangeGapMs`). It excludes time before the first attempt and after the last one.
Gaps can include stack setup and teardown. Do not add `claimMs` to the total: queue
requests can overlap these intervals and include the initial and final requests.

If GitHub cannot issue an OIDC token, DevHub is unavailable during planning, or a file
uses multiple fixture pools, CI uses static shards with the same durations.
A dynamic run requires all runners to pass and DevHub to confirm completion.

Use **Re-run failed jobs** to retry a build or shard. If GitHub reuses the matrix,
runners read their assignments from DevHub without reopening the old queue.
They run unfinished work directly. Only a completed queue can use Janitor to narrow
the retry to failed specs. If DevHub cannot restore an assignment, the job stops.
Use **Re-run all jobs** to create a new plan and run the full selection.

## Static shard distribution

| Step | What Happens |
|------|--------------|
| 1. Discovery | `playwright test --list` with `distribution-counter-reporter.ts` collects runnable specs (excluding `test.fixme()`/`test.skip()`), fixture pools, capabilities, and services |
| 2. Metrics | Get `avgDuration` per spec from Currents (last 7 days) |
| 3. Default | Missing specs get **60s** default (accounts for container startup) |
| 4. Group | Group specs by their resolved Playwright worker fixture pools |
| 5. Count | Count the fixture pools that start on each shard |
| 6. Split | Split a fixture-pool group when it exceeds **5 min** |
| 7. Limit | Aim for **5 min** of tests on each shard |
| 8. Bin Pack | Assign the heaviest items to the lightest shard |

### Why Group by Fixture Pool?

Playwright starts a worker for each worker fixture pool on a shard. Specs with
the same worker configuration can reuse that worker. Capability tags do not
define these groups. They select filters, reports, and Docker image pre-pulls.

### Why the Shard Count Has a Limit

The Docker build runs once. Each shard still needs checkout, environment setup,
browser installation and an image load. This cost does not change with the size of the
workload. An impact-scoped PR selects only a few specs. Without a limit, the
packer distributes those few minutes of tests over many runners, and each runner
pays the full setup cost.

`targetShardDuration` (5 minutes) limits the bucket count to
`ceil(totalTestTime / targetShardDuration)`. The packer creates only the shards
it can fill. `minShardSpecs` applies a second limit to the same count. Set it to
`1` to disable it.

The name says target, not minimum, because `ceil` divides the work evenly over
the shards that remain. A 12-minute selection gets 3 shards of 4 minutes, not 2
shards of 6 minutes. `floor` would enforce a true minimum, but it would also add
about 2 minutes of wall-clock time to keep one more runner idle.

The shard count never drops below the number of fixture-pool packing items.
This prevents one runner from starting multiple fixture groups.

The packer applies the limits before it fills the buckets. Bin-packing still
balances the shards. This is not a merge step after the packer runs.

The full suite has about 196 minutes of test time. It uses all 20 available shards.

Configure both values under `orchestration` in `janitor.config.mjs`.

### Self-Balancing

Metrics auto-correct over time. As grouped tests run, they report actual execution time (not startup overhead), so future distributions become more accurate.

## Writing Tests with Capabilities

### Use the capability option

```typescript
test.use({ capability: 'proxy' });
```

### Choose what a spec needs

| The test needs | Write |
|----------------|-------|
| A running n8n | Nothing. Use unique names and assert by identity |
| An empty database | The `@db:reset` tag. The harness resets the database before and after the test |
| A service, for example a mail server | A named capability, for example `test.use({ capability: 'email' })` |
| The same environment as the other specs of its suite | The config of the suite, for example `scheduler-test-config.ts` |
| An environment variable that n8n reads only at start | An inline `capability` with a comment that gives the reason |

Each inline `capability` object starts one more container stack, also when another spec has an
equal object. Do not add one to set a product default or to isolate data.

To count the pools, run this command. It does not need Docker:

```bash
node scripts/distribute-tests.mjs --matrix 40 --orchestrate --include-metadata 2>/dev/null \
  | jq '[.[].fixturePools[]] | unique | length'
```

### Available Capabilities

| Capability | Containers |
|------------|------------|
| `'proxy'` | Proxy server |
| `'email'` | Mailpit |
| `'source-control'` | Git server |
| `'oidc'` | OIDC provider |
| `'observability'` | VictoriaLogs + VictoriaMetrics + Vector |
| `'kafka'` | Kafka |
| `'external-secrets'` | LocalStack |
| `'kent'` | Sentry mock server |
| `'dynamic-credentials'` | Keycloak + dynamic credentials config |

## Modes vs Capabilities

**Capabilities** are add-on features you can combine with any infrastructure:
- Use `test.use({ capability: 'proxy' })` to configure the worker
- Add-on containers start alongside n8n

**Modes** (`@mode:X`) define the infrastructure configuration itself:
- `@mode:postgres` - n8n with PostgreSQL database (vs default sqlite)
- `@mode:queue` - n8n with EXECUTIONS_MODE=queue (workers via Bull, rarely used as tag)
- `@mode:multi-main` - n8n HA setup with leader election (implies queue mode)

Most e2e tests run against ALL modes via projects (`sqlite:e2e`, `postgres:e2e`, etc).
Use `@mode:X` only for tests that ONLY work with a specific infrastructure.

```typescript
// Capability - add-on feature
test.use({ capability: 'proxy' });
test('API mocking', ...);

// Mode - infrastructure requirement (no test.use needed, project handles it)
test('Postgres-specific test @mode:postgres', ...);

// Combined - capability ON a specific mode
test.use({ capability: 'observability' });
test('Multi-main logs @mode:multi-main', ...);
```

Service-backed capability tests and `@mode:X` tests skip local mode by default.

## Temporarily Disabling Tests

Use `test.fixme()` to mark tests that need fixing. Playwright marks `test.fixme()` and `test.skip()` tests as skipped during `playwright test --list`. The distribution reporter excludes specs with no runnable tests from CI distribution.

```typescript
// Individual test
test.fixme('broken test', async ({ n8n }) => {
  // Excluded from CI distribution automatically
});

// Entire describe block
test.describe('Feature', () => {
  test.fixme(); // Marks all tests in this block

  test('test 1', async ({ n8n }) => { ... });
  test('test 2', async ({ n8n }) => { ... });
});
```

## Attempt-Aware Retry Filtering

When a static shard fails in CI and the user clicks **Re-run failed jobs**, GitHub re-runs the full shard manifest. `janitor filter-shard` shrinks that to just the specs that failed in the previous attempt.

```bash
echo "$MATRIX_SPECS" | janitor filter-shard
```

- Reads candidate spec paths from stdin (newline- or space-separated)
- On `GITHUB_RUN_ATTEMPT == 1`: passes candidates through unchanged
- On `GITHUB_RUN_ATTEMPT > 1`: POSTs `{ runId, previousAttempt, candidates }` to the coordinator webhook (default `https://internal.users.n8n.cloud/webhook/failed-specs`, override with `--url=<...>` or `JANITOR_FILTER_SHARD_URL`), prints the intersection
- **Fails open** on any error (timeout, non-2xx, parse error, fallback response) — emits the original candidate list so a coordinator outage never breaks CI
- Wired into `test-e2e-reusable.yml` between "Pre-pull Test Container Images" and "Run Tests"; the coordinator (an n8n workflow) holds the Currents API key server-side, so fork PRs get the same benefit without exposing secrets

## Refreshing Metrics

For internal PRs, the matrix job fetches seven days of `multi-main:e2e` durations once for all shards.
It uses the checked-in timings for missing specs, fork PRs, or a failed request.
The fetch has a five-second limit across all pages. The job writes only to the runner's temporary directory.

To refresh the fallback file, set `CURRENTS_API_KEY` in your environment and run:

```bash
node packages/quality/testing/playwright/scripts/fetch-currents-metrics.mjs --project=nHHLA5
```

The snapshot in `.github/test-metrics/playwright.json` contains only measured durations for specs that still exist.
The planner assigns its default duration (60 seconds) when neither source has a measurement.
Use `nHHLA5` (n8n-ci) for PRs and `LRxcNt` for the legacy nightly E2E workflows.

**When to refresh:**
- Weekly (recommended)
- After significant test changes

Stale metrics do not cause an obvious failure. The packer still reports balanced
shards, because it balances against the durations in the file. The real spread is
what changes. A 3-month-stale file predicted a uniform 9.7 minutes for each
shard. Against refreshed durations, the same shards took 8.6 to 18.5 minutes.

**How to read the reported numbers:** Currents `avgDuration` is about 1.5 times
the test time that a shard uses in CI. Use `Total test time` and
`Expected wall-clock` to compare the shards with each other. Do not use them as
absolute predictions. `targetShardDuration` uses these same units.

## Static shard architecture

```
playwright test --list                @n8n/test-impact              distribute-tests.mjs
┌───────────────────────────┐        ┌──────────────────────────┐   ┌──────────────────────────┐
│ Runnable specs            │        │ Fixture-pool grouping    │   │ Loads janitor.config.mjs │
│ Fixture pools             │ ─────→ │ Group splitting          │ → │ Loads metrics JSON       │
│ Capabilities and services │        │ Greedy bin-packing       │   │ Maps capabilities →      │
│ (reporter JSON)           │        │ (distributeShards)       │   │   Docker images          │
└───────────────────────────┘        └──────────────────────────┘   │ Outputs GH Actions matrix│
                                                                    └──────────────────────────┘
```

`distribute-tests.mjs` runs one `playwright test --list` pass with
`distribution-counter-reporter.ts`. The reporter writes each runnable spec's fixture pools,
capabilities, and services. `distribute-tests.mjs` reads `orchestration` settings from
`janitor.config.mjs` and spec durations from the metrics file, filters the specs, and calls
`distributeShards` from `@n8n/test-impact` directly. It uses capabilities and services to select the Docker images for each shard.

In PR CI, `Install & Build` runs impact selection with `--select-impact` before it requests a Docker image. If no product E2E specs match, CI skips the product E2E matrix and shards. Engine E2E and performance tests can still request the image. Otherwise, the matrix job passes the saved selection to `--from-impact --devhub` and plans the run while the image builds.

### Representative spec selection

For a partial selection of at least 30 runnable specs, the matrix job can choose representative specs before it packs the shards. It skips this step for full runs, startup expansion, Playwright changes, and dependency changes. It also skips this step when `--grep-invert` excludes tests because the map records coverage for the entire spec. If the saved selection has no coverage context or the map revision differs, the job keeps the original selection.

The selector groups specs by the functions they hit in changed files and by their fixture pools, capabilities, and services. It keeps unmatched specs and at least one spec per group. Within a group, it prefers specs that cover different files outside the change. It ignores files that every member covers. Each file contributes 16, 4, 2, 1, then 0 points on successive hits. The selector stops when no remaining spec adds 16 points. This preserves mapped file coverage in each group, not necessarily the same assertions.

## Scripts

| Script | Purpose |
|--------|---------|
| `scripts/distribute-tests.mjs` | CI adapter — discovers specs via Playwright, calls `@n8n/test-impact`, maps images, outputs matrix |
| `scripts/fetch-currents-metrics.mjs` | Fetches metrics from Currents API |

### Testing Locally

```bash
# Shard matrix with Docker images
node scripts/distribute-tests.mjs --matrix 14 --orchestrate

# Get specs for shard 0
node scripts/distribute-tests.mjs 14 0
```

## Troubleshooting

| Problem | Solution |
|---------|----------|
| Specs not running | Check that the spec matches the Playwright project and `orchestration.specFilter` in `janitor.config.mjs` |
| Unbalanced shards | Refresh metrics - durations may have drifted |
| Worker not reused | Use the config of the suite instead of an inline capability. See [Choose what a spec needs](#choose-what-a-spec-needs) |
