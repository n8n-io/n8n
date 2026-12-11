# Deployment compatibility cells

API-only Playwright tests (project `deployment`, no browser, no e2e controller, 0 retries) that verify published n8n and task-runner images against real containers.

## Run locally

Set `TEST_IMAGE_N8N` and `TEST_IMAGE_TASK_RUNNER` for the cell you run. Without these variables, `n8n-containers` falls back to `n8nio/n8n:local` and `n8nio/runners:local`, which fail the distroless runner and `-pc` pointer-compression checks. Always set both variables explicitly when you pin images by `@sha256:` digest.

Run commands from the repository root with Docker running:

```bash
# IMG-01/IMG-05 (amd64) or IMG-02/IMG-06 (arm64): standard n8n + standard task runner
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/standard-image-pair.spec.ts

# IMG-07: standard n8n + distroless task runner
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly-distroless \
pnpm --filter n8n-playwright test:deployment tests/deployment/task-runner-distroless.spec.ts

# CRT-01 (amd64) or CRT-01/IMG-04/IMG-08 (arm64): -pc n8n + distroless task runner
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly-pc \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly-distroless \
pnpm --filter n8n-playwright test:deployment tests/deployment/cloud-image-pair.spec.ts

# CRT-02: Cloud launch settings (user 1000:1000, direct /usr/local/bin/node /usr/local/bin/n8n)
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly-pc \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly-distroless \
pnpm --filter n8n-playwright test:deployment tests/deployment/cloud-launch-settings.spec.ts

# CRT-03: Cloud mode and external hooks (N8N_DEPLOYMENT_TYPE=cloud + EXTERNAL_HOOK_FILES)
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly-pc \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly-distroless \
pnpm --filter n8n-playwright test:deployment tests/deployment/cloud-hooks.spec.ts

# CRT-04: Cloud plan memory limits (768 MiB RAM, no swap, 0.5 CPU under large payload)
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly-pc \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly-distroless \
pnpm --filter n8n-playwright test:deployment tests/deployment/cloud-memory-limits.spec.ts

# DEP-05: queue mode against pinned Redis 7
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
TEST_IMAGE_REDIS=redis:7.4.12-alpine \
pnpm --filter n8n-playwright test:deployment tests/deployment/redis-7.spec.ts

# DEP-06: queue mode against pinned Valkey
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
TEST_IMAGE_REDIS=valkey/valkey:9.2.1-alpine \
pnpm --filter n8n-playwright test:deployment tests/deployment/valkey.spec.ts

# ENV-09: Azure Blob binary data storage against Azurite (requires license env)
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/azure-binary-storage.spec.ts

# ENV-13: Azure Blob execution data storage against Azurite (requires license env)
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/azure-execution-storage.spec.ts

# ENV-14: standalone PostgreSQL with verified private-CA TLS
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/postgres-tls.spec.ts

# ENV-15: queue mode against Redis over TLS with ACL authentication
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/redis-tls-acl.spec.ts

# ENV-16: queue mode against a 3-node Redis Cluster
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/redis-cluster.spec.ts

# ENV-22: native HTTPS serving via N8N_PROTOCOL=https, N8N_SSL_KEY, and N8N_SSL_CERT
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/native-https.spec.ts

# PLT-02: custom CA certificate trust via /opt/custom-certificates
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/custom-ca-certificates.spec.ts

# PLT-04: standalone SQLite upgrade from pinned 2.x stable to 3.x nightly
TEST_IMAGE_N8N=ghcr.io/n8n-io/n8n:nightly \
TEST_IMAGE_TASK_RUNNER=ghcr.io/n8n-io/runners:nightly \
pnpm --filter n8n-playwright test:deployment tests/deployment/upgrade-2x-to-3x.spec.ts
```

## Cells

| Cell | Spec | `TEST_IMAGE_N8N` | `TEST_IMAGE_TASK_RUNNER` | Checks |
| --- | --- | --- | --- | --- |
| `IMG-01`/`IMG-05` (`amd64`), `IMG-02`/`IMG-06` (`arm64`) | `standard-image-pair.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | `runCodeNodes({ python: true })` (JS + Python Code nodes), n8n and runner image refs and architecture, standard runner label and user `runner` |
| `IMG-07` | `task-runner-distroless.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Distroless runner (for example `ghcr.io/n8n-io/runners:nightly-distroless`) | `runCodeNodes({ python: true })` (JS + Python Code nodes), n8n image ref and architecture, distroless runner label, architecture, and nonroot user `65532:65532` |
| `CRT-01` (`amd64`), `CRT-01`/`IMG-04`/`IMG-08` (`arm64`) | `cloud-image-pair.spec.ts` | Pointer-compressed `-pc` image (for example `ghcr.io/n8n-io/n8n:nightly-pc`) | Distroless runner (for example `ghcr.io/n8n-io/runners:nightly-distroless`) | `runCodeNodes({ python: true })` (JS + Python Code nodes), distroless runner, image architecture, V8 pointer compression enabled |
| `CRT-02` | `cloud-launch-settings.spec.ts` | Pointer-compressed `-pc` image (for example `ghcr.io/n8n-io/n8n:nightly-pc`) | Distroless runner (for example `ghcr.io/n8n-io/runners:nightly-distroless`) | `runWebhook()` + `runCodeNodes({ python: true })`, user `1000:1000`, direct `/usr/local/bin/node` entrypoint with `/usr/local/bin/n8n` command (PID 1), `NODE_PATH=/usr/local/lib/node_modules`, distroless runner, V8 pointer compression enabled |
| `CRT-03` | `cloud-hooks.spec.ts` | Pointer-compressed `-pc` image (for example `ghcr.io/n8n-io/n8n:nightly-pc`) | Distroless runner (for example `ghcr.io/n8n-io/runners:nightly-distroless`) | Cloud deployment mode (`N8N_DEPLOYMENT_TYPE=cloud`) with a synthetic CommonJS hook file mounted via `EXTERNAL_HOOK_FILES`, `/rest/settings` reports `deployment.type === 'cloud'` and includes the `frontend.settings` mutation, `runWebhook()` + `readExecution()`, hook events file confirms `frontend.settings`, `n8n.ready`, `workflow.afterCreate`, and `workflow.postExecute` fired on the `-pc` container, distroless runner, V8 pointer compression enabled |
| `CRT-04` | `cloud-memory-limits.spec.ts` | Pointer-compressed `-pc` image (for example `ghcr.io/n8n-io/n8n:nightly-pc`) | Distroless runner (for example `ghcr.io/n8n-io/runners:nightly-distroless`) | 768 MiB container memory limit with swap disabled (`HostConfig.Memory` and `HostConfig.MemorySwap`), `0.5` CPU quota, cgroup memory limit and V8 heap cap active, V8 pointer compression and distroless runner, large-payload webhook workflow (~4.3 MiB, 4,000 items), zero OOM kills or restarts, follow-up `runWebhook()`, `/healthz`, and `signIn()` |
| `DEP-05` | `redis-7.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Queue mode (`workers: 1`), `runWebhook()` + `runCodeNodes()`, `INFO server` reports engine `redis` and major version `7`, Bull job counter advances |
| `DEP-06` | `valkey.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Queue mode (`workers: 1`) with `TEST_IMAGE_REDIS=valkey/valkey:9.2.1-alpine`, `runWebhook()` + `runCodeNodes()`, `INFO server` reports engine `valkey` and major version `9`, Bull job counter advances |
| `ENV-09` | `azure-binary-storage.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Queue mode (`workers: 1`, `services: ['azurite']`, `N8N_DEFAULT_BINARY_DATA_MODE=azure`), `roundTripBinary()` + `readExecution()`, uploaded and worker-written binary blobs verified in Azurite |
| `ENV-13` | `azure-execution-storage.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Standalone SQLite (`services: ['azurite']`, `N8N_EXECUTION_DATA_STORAGE_MODE=azure`), `runWebhook()` + `readExecution()`, execution bundle blob verified in Azurite, SQLite records `storedAt="az"` with zero `execution_data` rows |
| `ENV-14` | `postgres-tls.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Standalone PostgreSQL with private-CA TLS (`postgres: true`, `postgresTls: true`), `runWebhook()` + `readExecution()`, `DB_POSTGRESDB_SSL_*` verified, `pg_stat_ssl` confirms encrypted TCP connections from n8n, and startup fails with a certificate verification error when given an untrusted CA |
| `ENV-15` | `redis-tls-acl.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Queue mode (`workers: 1`, `redisTls: true`, `redisAcl: true`), `runWebhook()` + `readExecution()`, Redis plaintext port disabled (`0`) with `default` ACL user off, `CLIENT LIST` confirms main and worker clients authenticate as the ACL user on TLS port `6380`, Bull job counter advances |
| `ENV-16` | `redis-cluster.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Queue mode (`workers: 1`, `services: ['redisCluster']`), `runWebhook()`, all 3 cluster nodes healthy across 16384 slots, `MOVED` redirect and cluster slot routing on `{bull}:jobs:id`, main and worker process execution via Redis cluster client |
| `ENV-22` | `native-https.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Native HTTPS serving (`N8N_PROTOCOL=https`, `N8N_SSL_KEY`, `N8N_SSL_CERT` with private-CA leaf certificate), `runWebhook()` + `readExecution()` over HTTPS, verified TLS handshake confirms served certificate fingerprint, subject, issuer, SANs, and serial match the mounted fixture cert, plain HTTP fails on that port, and CA-verified HTTPS `/healthz` and webhook requests return 200 |
| `PLT-02` | `custom-ca-certificates.spec.ts` | Standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Standard runner (for example `ghcr.io/n8n-io/runners:nightly`) | Standalone stack with a private-CA HTTPS target (`tlsProxy: { mountCaCert: true }`), verifies `/opt/custom-certificates` mount, `c_rehash` symlink, `SSL_CERT_DIR`, and `--use-openssl-ca`, executes an HTTP Request node workflow against the private-CA HTTPS endpoint, and confirms the same call fails TLS verification when `/opt/custom-certificates` is omitted |
| `PLT-04` | `upgrade-2x-to-3x.spec.ts` | 3.x standard image (for example `ghcr.io/n8n-io/n8n:nightly`) | Internal (`N8N_RUNNERS_MODE=internal`) | Boots standalone SQLite on `TEST_IMAGE_N8N_UPGRADE_FROM` (2.x stable), seeds workflow, credential, execution, active webhook, and filesystem binary file in `~/.n8n/binaryData`, upgrades via `replaceN8N()`, verifies `binaryData/` renamed to `storage/`, and confirms all seeded state and webhook still work |

## Parameters

| Env | Default | Meaning |
| --- | --- | --- |
| `TEST_IMAGE_N8N` | `n8nio/n8n:local` | Published n8n image reference (tag or `@sha256:` digest) |
| `TEST_IMAGE_TASK_RUNNER` | Derived from `TEST_IMAGE_N8N` | Published task-runner image reference (set explicitly for distroless or digest-pinned images) |
| `TEST_IMAGE_N8N_UPGRADE_FROM` | `ghcr.io/n8n-io/n8n@sha256:17a3e5a8c5e2a7440cc757f5392d57b50eefdfd46eac4532a7dea9bf2735d9ae` (`2.49.7`) | Pinned 2.x source n8n image reference for the `PLT-04` upgrade cell |
| `TEST_IMAGE_REDIS` | `redis:7.4.12-alpine` | Redis or Valkey image reference for queue-mode cells |
| `DEPLOYMENT_CHANNEL` | `local` | Channel annotation (`master` in CI) |
| `DEPLOYMENT_ARCH` | Host arch (`amd64` on `x64`, `arm64` on `arm64`) | Expected container image architecture, annotation, and Currents group suffix |

## Layout

| File | Responsibility |
| --- | --- |
| `probe.ts` | Relative-path REST probe (`checkHealth`, `readSettings`, `signIn`, `runWebhook`, `runCodeNodes`, `readExecution`, `roundTripBinary`), image, architecture, and runtime assertions, and the shared `runDeploymentCell()` runner |
| `standard-image-pair.spec.ts` | `@cell:IMG-01`/`@cell:IMG-05` (`amd64`) and `@cell:IMG-02`/`@cell:IMG-06` (`arm64`) spec for standard n8n with the standard task runner |
| `task-runner-distroless.spec.ts` | `@cell:IMG-07` spec for standard n8n with the distroless task runner |
| `cloud-image-pair.spec.ts` | `@cell:CRT-01` (`amd64`) and `@cell:CRT-01`/`@cell:IMG-04`/`@cell:IMG-08` (`arm64`) spec for `-pc` n8n with the distroless task runner |
| `cloud-launch-settings.spec.ts` | `@cell:CRT-02` spec for Cloud container launch settings (`1000:1000`, `/usr/local/bin/node`, `/usr/local/bin/n8n`, `NODE_PATH`) |
| `cloud-hooks.spec.ts` | `@cell:CRT-03` spec for Cloud deployment mode (`N8N_DEPLOYMENT_TYPE=cloud`) and external hooks (`EXTERNAL_HOOK_FILES`) |
| `cloud-memory-limits.spec.ts` | `@cell:CRT-04` spec for Cloud starter memory limits (768 MiB RAM, no swap, 0.5 CPU) under a large-payload workflow |
| `redis-7.spec.ts` | `@cell:DEP-05` spec for queue mode against pinned Redis 7 |
| `valkey.spec.ts` | `@cell:DEP-06` spec for queue mode against pinned Valkey |
| `azure-binary-storage.spec.ts` | `@cell:ENV-09` spec for Azure Blob binary data storage against Azurite |
| `azure-execution-storage.spec.ts` | `@cell:ENV-13` spec for Azure Blob execution data storage against Azurite |
| `postgres-tls.spec.ts` | `@cell:ENV-14` spec for standalone PostgreSQL with verified private-CA TLS |
| `redis-tls-acl.spec.ts` | `@cell:ENV-15` spec for queue mode against Redis over TLS with ACL authentication |
| `redis-cluster.spec.ts` | `@cell:ENV-16` spec for queue mode against a 3-node Redis Cluster |
| `native-https.spec.ts` | `@cell:ENV-22` spec for native HTTPS serving (`N8N_PROTOCOL=https`, `N8N_SSL_KEY`, `N8N_SSL_CERT`) |
| `custom-ca-certificates.spec.ts` | `@cell:PLT-02` spec for custom CA certificate trust mounted into `/opt/custom-certificates` |
| `upgrade-2x-to-3x.spec.ts` | `@cell:PLT-04` spec for standalone SQLite 2.x stable to 3.x nightly upgrade |

## CI

`.github/workflows/test-deployment-cells.yml` ("Test: Deployment cells") runs after a successful scheduled `Docker: Build and Push` run on `master`. A manual run also tests the published `master` nightly. The workflow pins the GHCR images by digest, runs each matrix group with 0 retries, and reports to the `n8n-nightly-compatibility` Currents project (`tlfUav`).
