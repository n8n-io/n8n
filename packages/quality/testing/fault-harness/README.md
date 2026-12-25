# Fault harness

`@n8n/fault-harness` runs a real n8n stack in Docker under test control. Use it when a bug depends on timing between processes, for example a worker that gets SIGTERM while it holds a job. A test can pause any method inside a running n8n process. It can then signal, freeze or restart containers, slow or cut the network, and read Postgres, Redis and the logs.

The harness needs no change to n8n. It works on released images and on local builds.

## Set up

From the repository root, install and build the packages the harness depends on:

```bash
pnpm install
pnpm turbo build --filter='@n8n/fault-harness^...' > build.log 2>&1
```

Docker must be running. A stack starts Postgres, Redis, a main and its workers as separate containers.

## Run the scenarios

A scenario reproduces one bug, and it runs twice. The `before` variant runs on a release that has the bug and checks that the bug shows. The `after` variant runs on the first release with the fix and checks that the bug is gone.

The scenarios live in `packages/quality/testing/playwright/tests/infrastructure/fault-harness/`. The file `scenarios.json` in that directory lists each one with its spec file and its `before` and `after` images. The `pnpm scenarios` command reads that list, pulls the images it needs, runs each variant several times and prints a table of passes, with the reason for each run that failed. Build the packages the Playwright suite depends on first:

```bash
pnpm turbo build --filter='n8n-playwright^...' > build.log 2>&1
cd packages/quality/testing/fault-harness
pnpm scenarios                                     # every scenario, both variants, 5 runs each
pnpm scenarios worker-drain-long-task --runs 1     # one scenario, one run per variant
pnpm scenarios --variant before                    # only the before images
```

A `before` run passes only when it shows the bug as the spec describes. A `before` run that fails for another reason counts as a failure. An image that cannot be pulled shows `image missing` and fails the run. A variant with no image shows `no image` and is skipped. The command exits with a non-zero code when any variant did not pass on every run.

## Read the results

The command prints the results directory when it finishes. By default it is `fault-harness-results/<timestamp>/` under your system temporary directory, and `--out` changes it. Each variant writes a Playwright JSON report, `<scenario>.<variant>.json`, with one test result per run. Each result has a `scenario` attachment, base64-encoded JSON, that holds the record of the run: the values the scenario recorded, the checks that failed, any error, and a timeline of the steps with their times in milliseconds.

The container logs of a run are in `<scenario>.<variant>/<test>/<scenario>/logs/`, one file for each n8n process: `main.log`, `worker-1.log` and so on. Playwright adds `-repeat1` to the `<test>` folder of the second run, `-repeat2` to the third, and so on; the table shows that suffix. If a log cannot be saved, the record has a `logsError`.

To run one spec without the table, run Playwright from its package:

```bash
cd packages/quality/testing/playwright
TEST_IMAGE_N8N=n8nio/n8n:2.38.3 FAULT_HARNESS_VARIANT=before npx playwright test --project=fault-harness --reporter=line tests/infrastructure/fault-harness/<spec>
```

Set `TEST_IMAGE_N8N` on the command itself, because the containers package reads it when it loads. Without `FAULT_HARNESS_VARIANT`, a spec runs as `after`. The `fault-harness` project is separate from the `*:infrastructure` projects, so `pnpm test:infrastructure` does not start these scenarios.

## Write a scenario

A scenario is a Playwright spec in the fault-harness directory plus an entry in `scenarios.json`. The spec starts a stack with the `scenario` fixture, declares the hooks it needs, drives the stack, and then checks the outcome for the variant under test. This example pauses a job on the worker, sends SIGTERM, releases the job and checks that the execution still finishes:

```ts
import { test as base } from '@playwright/test';
import { chain, FILES, is, nodes, scenarioFixture, type ScenarioFixtures, signal, waitForExit, webhookPath } from '@n8n/fault-harness';

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test('worker drain: a running job finishes before the worker exits', async ({ scenario }) => {
	const { s, harness } = await scenario('drain-example', {
		workers: 1,
		runners: 'internal',
		scale: 6,
		hooks: [
			{
				point: 'job-start',
				file: FILES.jobProcessor,
				target: 'JobProcessor.prototype',
				method: 'processJob',
				detail: { executionId: 'args.0.data.executionId' },
			},
		],
	});

	await harness.api.signIn();
	const path = webhookPath('drain');
	await harness.api.createWorkflow(chain('drain', [nodes.webhook(path), nodes.code('Code', 'return [{ json: {} }];')]));

	const worker = harness.worker(1);
	const point = harness.hook('job-start');
	await point.arm();
	const hit = point.waitHit(30_000);
	await harness.api.webhook(path);
	const { detail } = await hit;

	await signal(worker, 'SIGTERM');
	await point.release(worker);
	const exit = await waitForExit(worker, 90_000);
	const execution = await harness.db.waitForExecution(String(detail.executionId), 90_000);

	s.verify({
		always: [['worker exit code', exit?.exitCode, is(0)]],
		after: [['execution status', execution.status, is('success')]],
	});
});
```

Always wait on something the product does: a log line that names an execution id, a process exit, a row in Postgres, or a state in Bull. Never wait a fixed time, because Docker timing varies from run to run. Log text can change between versions, so when the line you need differs between the `before` and `after` images, add an `observe` hook on the method instead and wait for its hit.

Checks are plain data. `s.verify` takes `before`, `after` and `always` lists of `[label, value, expectation]` entries, runs the lists for the current variant together with `always`, and returns the labels that failed. The expectations are `is`, `isNot`, `below`, `atMost`, `includes`, `excludes` and `anything`. Use `s.mark`, `s.step` and `s.race` to add steps to the timeline, and `s.set` to record values in the record. After the test, the fixture saves the logs, stops the stack and attaches the record, also when the test timed out. It fails the test when a check failed or the stack did not stop, so a spec needs no assertion on `s.verify`. Do not stop the stack in an `afterEach`, because it runs before the fixture saves the logs. Call `s.collectLogs` to read the logs in a check: it saves the container logs and returns them by container name. It throws when it cannot read or write one.

To add the scenario to `pnpm scenarios`, give it an entry in `scenarios.json`. The key is the scenario name, in lower case with dashes. The entry names the `spec` file, the released `before` and `after` images (`null` when no release has the fix yet), the `issue` it reproduces, optionally `env` values whose names start with `FAULT_HARNESS_`, and `needsLicence: true` for a scenario that starts more than one main. Two entries can share one spec and differ only in `env`; the external runner variants do this with `FAULT_HARNESS_RUNNERS=external`.

When a spec hooks a method for the first time, add it to `src/hooks/catalogue.ts`, with `since` if older releases do not have it. A unit test fails when a spec hooks a method the catalogue does not list. The catalogue does not list the engine v2 chaos hooks. The stack start fails when one of them is not installed.

## Multi-main scenarios

A stack with more than one main needs a licence that allows several mains. Set `N8N_LICENSE_ACTIVATION_KEY` or `N8N_LICENSE_CERT` in your shell first; without one the stack fails to start, and `pnpm scenarios` skips the entries with `needsLicence` and shows them as `needs licence`. The stack uses the sandbox licence tenant by default, so use a sandbox key. Never commit a key or a cert.

Each new stack activates the key again. For many runs a cert is faster: start one stack with the key, read `license.cert` from the `settings` table, and export it as `N8N_LICENSE_CERT`.

`LEADER_HOOKS` logs each leader takeover and step-down in the mains. `fastLeaderElection` shortens the leader key TTL and check interval. `currentLeader` waits until exactly one main leads. `oneLeaderAtATime` finds periods in which two mains both led.

## Chaos runs

`pnpm chaos` starts a stack with one main and two workers, sends a steady webhook workload, and applies a random schedule of faults chosen from a seed. A fault can kill or stop a process, freeze it, delay or cut its link to Postgres or Redis, or arm a hook for a while that makes a worker fail a job or report a lock renewal as failed, so Bull stops renewing that job. Two faults on one container never overlap in time. Each 2.5 s, one more request starts an execution that runs for twice the Bull lock, so a renewal that fails early in the job lets its lock expire. The settle wait starts after the length of such a job. After the schedule, the run checks that every execution finished, no accepted request was lost, no run wrote its row twice, every successful run wrote its row, no execution crashed unless a kill fault ran, and the queue drained.

```bash
TEST_IMAGE_N8N=n8nio/n8n:2.42.2 pnpm chaos                       # random seed
TEST_IMAGE_N8N=n8nio/n8n:2.42.2 pnpm chaos --seed 1234 --shrink  # replay a seed and shrink it
TEST_IMAGE_N8N=n8nio/n8n:2.42.2 pnpm chaos --schedule shrunk.json # run a saved schedule
```

`pnpm chaos --engine in-process` or `--engine remote` runs the same workload on engine v2 instead, without the long jobs. The stack has one main and no workers; in remote mode it also has the `n8n engine` container with its own Postgres, and Redis. Hook faults fail an engine store call (the execution load in the start handler, the step claim in the ready handler, or the step load in the settled handler), or, in remote mode, kill the engine container just after a step completes. Freeze faults hit the main and, in remote mode, the engine container. Kill and stop faults hit only the engine container, because a restarted container gets a new host port and the REST client keeps the old one. So in-process mode leaves `kill` and `stop` out of the default `--kinds`, and rejects them. Network faults slow or cut the links between the main, the engine, their Postgres databases and Redis. After the schedule, the run reads the `n8n_engine` database and checks that every accepted request started exactly one execution, every execution reached a final status, no execution is `running` with no queued, running or waiting step, and no run wrote its row twice. The profile divides the engine reconciliation interval, its stale thresholds for queued and running work, and its wait sweep interval by 30, with `set` hooks. The engine then checks for stale work every 2 s, repairs a queued execution or step after 2 s, and fails a step left `running` by a crash after 20 s. So `--settle` defaults to 60 s here. Only an image that has the running-step repair (CAT-2938) repairs a step left `running`. On an older image such a step stays `running`, and a kill that lands while a step runs stays a violation.

The run prints its seed and the schedule first. At the end it prints the command that replays the same image, schedule and workload. A schedule file can hold only faults that the generator can pick for the stack. For example, the run rejects a `kill` or `stop` on the main before it starts the stack. The command exits with a non-zero code when an invariant fails or a fault could not be applied. The run also lists each hook fault that no call hit while it was armed. It counts the hits of the point in the container log before the arm and after the disarm. Such a fault does not fail the run, but the run did not test it. With `--shrink`, a failing run removes faults one at a time while the schedule still fails. It stops when no single removal keeps the schedule failing, or when the budget runs out. The result is locally minimal, not always the smallest failing schedule, and it can be the empty schedule. The shrinker prints one line for each candidate run. It writes the result to `seed-<seed>-shrunk-<time>.json` in the output folder and prints the command that runs it with `--schedule`. A candidate fails only when it breaks an invariant that the first run broke. A seed fixes the schedule but not the outcome, because Docker timing still varies. So the shrinker runs each candidate up to `--repeats` times, stops early when the outcome is certain, and keeps the candidate only when it fails at least `--min-failures` times. The first run writes its logs and a `record.json` to `fault-harness-chaos/` under your system temporary directory, or to `--out`. The `record.json` also holds the run options. The shrink runs write no logs and no record, so replay the shrunk schedule to get them. Run `pnpm chaos --help` for the other options.

## How it works

The harness builds on the `n8n-containers` stacks. It loads a preload script into every n8n process through `NODE_OPTIONS`. The preload wraps the methods named in the hook specs as their files load. The test arms and releases hooks by writing files inside the container. It reads hits from `[fault-harness]` lines in the container log. Signals, freezes and restarts use `docker kill`, `docker pause` and `docker start`. Network faults run `tc netem` in a short-lived sidecar that shares the network of the sender container. The harness builds the `n8n-fault-harness/netem` image on first use.

`HarnessStack.start` starts a stack with its hooks. The stack has a REST client (`harness.api`), a Postgres probe (`harness.db`) and a Redis probe (`harness.redis`). The `engine` option runs engine v2 in the main (`in-process`) or in its own container (`container`, reached with `harness.engine()`), and `harness.engineDb` reads the engine database. `chain(name, nodes, ENGINE_V2_SETTINGS)` builds a workflow that runs on engine v2. The `scale` option divides the Bull lock, lock renewal and stall timeouts and the graceful shutdown window. A test that waits for a stalled job then takes seconds, not minutes. `scale` must be 1 or more. `env` can override any single value. `chain(name, nodes)` builds a workflow that runs the nodes in order, from `nodes.webhook` and `nodes.code`.

Single-main stacks start with an empty licence, so a licence in your shell cannot change their results. A licence that the test sets in `env` still applies.

### Hook specs

A hook wraps one method in a compiled n8n file. By default it pauses the call until the test releases it. It can also only log the call, make it fail, or skip it. The test arms a method hook with `harness.hook(point).arm()`, waits for it with `waitHit`, which returns each hit once, and lets the call continue with `release`. `harness.hook` controls the hook in every container of its `roles`; pass a list of containers as the second argument to use fewer. All controls of one hook share the hits they returned, so only one of two waits gets a hit. A `set` hook wraps no method: it writes fixed values into the module when the file loads, before n8n reads them. It logs no hit and needs no arm or release. `HarnessStack.start` fails at once if a hook did not install, so a wrong file or method name fails before the test starts. The error names a temp folder with the log of each n8n container.

| Field | Meaning |
|---|---|
| `point` | Name of the hook, used to arm it and to match its hits |
| `file` | Path suffix of the compiled file; `FILES` lists the known ones |
| `target`, `method` | Where the method lives inside the module exports, such as `JobProcessor.prototype`, `prototype` for a class export, or `''` for the exports object, and the method name. A `set` hook has a `target` and no `method` |
| `kind` | `pause` (default: wait for release, then call through), `observe` (log a hit only), `fault` (fail the call), `drop` (return `returns` without calling), or `set` (write `values`) |
| `arm` | `file` (default: the test arms it) or `always` (default for `observe`) |
| `once` | Fire once each time the hook is armed; default for every kind except `drop`. A hook with `arm: 'always'`, such as an `observe` hook by default, has no arm to use up, so it fires on every matching call |
| `scope` | Another method (`file`, `target`, `method`); fire only inside a call of it, at most once per call, for every kind |
| `where` | Conditions on the call, such as `[{ path: 'args.0.node.name', equals: 'Pause' }]`; a condition can use `truthy` instead of `equals` |
| `detail` | Values to log with each hit, such as `{ executionId: 'args.0.executionId' }` |
| `phase` | `before` the call or `after` it resolves, when `where` and `detail` can also read `result`; default `before`, except `fault`, which calls through and then rejects |
| `returns` | Value that a `drop` resolves with |
| `preserve` | For a `fault` after the call: methods to copy from the original return value onto the rejected promise |
| `values` | For a `set` hook: JSON values to write onto the `target` object, such as `{ runningStepMs: 20000 }`. Each key must already be a writable data property of the target, so write a constant on the module that defines it, not on an `index.js` that re-exports it through a getter. Otherwise the hook logs `missing` and writes nothing. The only other fields a `set` hook takes are `point`, `file`, `roles`, `lazy` and `optional` |
| `roles`, `lazy` | Containers that must show the hook installed before the test starts (`main`, `worker` or `engine`; default `worker`); `lazy` skips that check for a file that loads only on first use |
| `optional` | For a file that older images do not have: the install check passes when the file never loads, and still fails when it loads without the method or keys |

Paths in `where` and `detail` start at `args`, `this`, `scope.args` or `result`. If a `where` path throws, the hook logs `error` and the call runs as normal. A paused call continues by itself after two minutes if the test never releases it.

### Network faults

`network.delay(from, to, ms)` delays the traffic that one container sends to another, and `network.cut(from, to)` drops it. `network.restore(from)` removes the fault. A new fault from a container replaces its previous fault, even one to a different container. Traffic from other containers does not change.

## Limits

Hooks depend on compiled file paths and on class and method names, so a refactor in n8n can break them. The install check names every hook that does not install. Log text can change between versions.

The runners image follows `TEST_IMAGE_N8N` with the same registry, organisation and tag: `ghcr.io/n8n-io/n8n:pr-1` gives `ghcr.io/n8n-io/runners:pr-1`. `TEST_IMAGE_TASK_RUNNER` overrides it, but `pnpm scenarios` ignores that value and always uses the runners image of each variant. The `image` option of `HarnessStack.start` changes only the n8n image, so use it only with internal runners.

A test with shortened timeouts shows the mechanism of a bug, not its timing in production.

## Clean up

The tests call `stopAllStacks` after each test, and `pnpm chaos` calls it on Ctrl-C. If a process dies before that, remove what is left:

```bash
docker ps -aq --filter 'name=^harness-' | xargs docker rm -f
docker network prune -f --filter 'label=org.testcontainers=true'
```

## Test the harness

```bash
pnpm test                                  # unit tests, no Docker
pnpm --filter @n8n/fault-harness test:docker    # contract tests against real stacks
```

The Docker tests start real stacks one at a time. The smoke test runs on `n8nio/n8n:2.42.2`, or on the image in `TEST_IMAGE_N8N`. The install test checks that every method in the catalogue installs in each scenario image you have locally, and lists the other images as skipped. The network test checks that a delay, a cut and a restore change the link from a main to Postgres. The workload test checks that a healthy stack records one effect for each accepted request.
