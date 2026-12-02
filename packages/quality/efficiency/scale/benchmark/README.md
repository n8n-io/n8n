# n8n benchmarking tool

Tool for executing benchmarks against an n8n instance.

Run the `pnpm --filter @n8n/n8n-benchmark` commands below from the repository root. pnpm runs each script in the benchmark package directory.

## Directory structure

```text
packages/quality/efficiency/scale/benchmark
├── scenarios        Benchmark scenarios
├── src              Source code for the n8n-benchmark cli
├── Dockerfile       Dockerfile for the n8n-benchmark cli
├── infra            Terraform code for the cloud benchmark environment
├── scripts          Orchestration scripts
```

## Benchmarking an existing n8n instance

The easiest way to run the existing benchmark scenarios is to use the benchmark docker image:

```sh
docker pull ghcr.io/n8n-io/n8n-benchmark:latest
# Print the help to list all available flags
docker run ghcr.io/n8n-io/n8n-benchmark:latest run --help
# Run all available benchmark scenarios for 1 minute with 5 concurrent requests
docker run ghcr.io/n8n-io/n8n-benchmark:latest run \
	--n8nBaseUrl=https://instance.url \
	--n8nUserEmail=InstanceOwner@email.com \
	--n8nUserPassword=InstanceOwnerPassword \
	--vus=5 \
	--duration=1m \
	--scenarioFilter=single-webhook
```

### Using custom scenarios with the Docker image

It is also possible to create your own [benchmark scenarios](#benchmark-scenarios) and load them using the `--testScenariosPath` flag:

```sh
# Assuming your scenarios are located in `./scenarios`, mount them into `/scenarios` in the container
docker run -v ./scenarios:/scenarios ghcr.io/n8n-io/n8n-benchmark:latest run \
	--n8nBaseUrl=https://instance.url \
	--n8nUserEmail=InstanceOwner@email.com \
	--n8nUserPassword=InstanceOwnerPassword \
	--vus=5 \
	--duration=1m \
	--testScenariosPath=/scenarios
```

## Running the entire benchmark suite

The benchmark suite consists of [benchmark scenarios](#benchmark-scenarios) and different [n8n setups](#n8n-setups).

### Locally

```sh
pnpm --filter @n8n/n8n-benchmark benchmark-locally
```

You can filter to a specific scenario and setup:

```sh
# Run only the http-node scenario with the sqlite setup
pnpm --filter @n8n/n8n-benchmark benchmark-locally --runDir /tmp/n8n-data --scenarioFilter http-node sqlite
```

### In the cloud

The cloud environment is a dedicated Azure VM. [`./infra`](./infra/) holds the
Terraform code that creates it.

Create the environment, run the benchmarks, then delete the environment:

```sh
pnpm --filter @n8n/n8n-benchmark provision-cloud-env
pnpm --filter @n8n/n8n-benchmark benchmark-in-cloud
pnpm --filter @n8n/n8n-benchmark destroy-cloud-env
```

## Running the `n8n-benchmark` cli

The `n8n-benchmark` cli is a node.js program that runs one or more scenarios against a single n8n instance.

### Locally with Docker

Build the Docker image:

```sh
# Must be run in the repository root
# k6 doesn't have an arm64 build available for linux, we need to build against amd64
docker build --platform linux/amd64 -t n8n-benchmark -f packages/quality/efficiency/scale/benchmark/Dockerfile .
```

Run the image

```sh
docker run \
  -e N8N_USER_EMAIL=user@n8n.io \
  -e N8N_USER_PASSWORD=password \
  # For macos, n8n running outside docker
  -e N8N_BASE_URL=http://host.docker.internal:5678 \
  n8n-benchmark
```

### Locally without Docker

Requirements:

- [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/)
- Node.js v24 or higher

Set `N8N_USER_EMAIL` and `N8N_USER_PASSWORD` in your environment before you run the CLI.

```sh
pnpm --filter @n8n/n8n-benchmark build > benchmark-build.log 2>&1

# Run tests against http://localhost:5678 with specified email and password
pnpm --filter @n8n/n8n-benchmark exec ./bin/n8n-benchmark run
```

## Benchmark scenarios

A benchmark scenario defines one or multiple steps to execute and measure. It consists of:

- Manifest file which describes and configures the scenario
- Any test data that is imported before the scenario is run
- A [`k6`](https://grafana.com/docs/k6/latest/using-k6/http-requests/) script which executes the steps and receives `API_BASE_URL` environment variable in runtime.

Available scenarios are located in [`./scenarios`](./scenarios/).

A workflow keeps the `id` from its file when the CLI imports it. Before the import, the CLI deletes the benchmark workflows (names that start with `[BENCHMARK]`) that have the same name or the same `id`. If a different workflow uses the same `id`, the import fails and the CLI does not change that workflow. To call a workflow from another workflow (for example as a sub-workflow), set a fixed `id` in the workflow file that is called and use that `id` in the workflow that calls it.

## n8n setups

An n8n setup defines one n8n runtime configuration with Docker Compose. The setups are in [`scripts/n8n-setups`](scripts/n8n-setups/).

| Setup | Description |
| --- | --- |
| `sqlite` | Single main with SQLite |
| `sqlite-ledger` | The `sqlite` setup with the `execution-ledger` module on. Compare its results with `sqlite` to see the effect of the execution ledger |
| `postgres` | Single main with PostgreSQL |
| `postgres-native-evaluation` | The `postgres` setup with native expression evaluation on the `vm` engine. Compare its results with `postgres` to see the effect of native evaluation |
| `scaling-single-main` | Queue mode with one main and two workers |
| `scaling-multi-main` | Queue mode with two mains behind a load balancer and two workers. Needs an n8n license |
| `scaling-multi-main-ledger` | The `scaling-multi-main` setup with the `execution-ledger` module on. Compare its results with `scaling-multi-main` to see the effect of the execution ledger. Needs an n8n license |
| `engine-v2` | One main (control plane) and an engine v2 data plane in separate role containers: one api, one orchestrator and two step workers |

All setups run task runners in external mode. In the `engine-v2` setup, each step worker has its own runners container.

### Engine v2 setup

The `engine-v2` setup runs the main in remote engine mode. The engine v2 data plane runs as `n8n engine` containers, and each container runs one role (`N8N_ENGINE_ROLES`):

| Container | Role | What it does |
| --- | --- | --- |
| `n8n_engine_api` | `api` | Serves the engine API. The main sends the executions to it. It runs the engine database migrations before the other roles start |
| `n8n_engine_orchestrator` | `orchestrator` | Plans the executions, with an orchestration concurrency of 16. It also repairs stuck executions and deletes old executions |
| `n8n_engine_step_worker1`, `n8n_engine_step_worker2` | `step-worker` | Run the nodes, with a step concurrency of 4 each. Each step worker runs a task broker, and its own runners container connects to it to run the JS and Python Code nodes |

The roles share the work through queues in Redis. The engine containers keep their data in the `n8n_engine` database on the same PostgreSQL server as the main. The main and the engine containers share one binary data directory.

Results from this setup are not directly comparable with `engine-v2` results from before the role split. Before the split, the setup ran two engines with all roles behind a load balancer.

The setup tells the benchmark CLI to:

- Set `settings.engineType` to `v2` on every imported workflow (`BENCHMARK_ENGINE_TYPE=v2`).
- Skip the scenarios that do not list `v2` in `supportedEngines` in their manifest.

Each scenario manifest must set `supportedEngines`. If a scenario does not list `v2`, the engine-v2 benchmark skips it; add `v2` only after you confirm that engine v2 runs all of its workflows.

The `n8n engine` command, with support for `N8N_ENGINE_ROLES`, must be in the n8n image that you test.
