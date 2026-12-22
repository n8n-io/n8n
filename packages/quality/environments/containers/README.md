# n8n Test Containers

A composable container stack for n8n testing. Describe what you need, it builds the environment.

## Quick Start

```bash
#build the container
pnpm build:docker
```
Alternatively, set `N8N_DOCKER_IMAGE=n8nio/n8n:latest`.

The local Docker build prepares fresh SQLite and PostgreSQL databases once per image.
CI caches these templates with the test images. Each stack gets its own copy.
If you already have `n8nio/n8n:local`, run `pnpm --filter n8n-containers stack:prepare` once.
For migration tests, set `N8N_TEST_DISABLE_TEMPLATE_DB=1` to start with an empty database.

Run the following commands in `packages/quality/environments/containers`.

```bash
# Basic n8n (SQLite)
pnpm stack

# With PostgreSQL
pnpm stack --postgres

# Queue mode (Redis + PostgreSQL + worker)
pnpm stack --queue

# Multi-main cluster
pnpm stack --mains 2 --workers 1

# Engine v2 in its own container, or one container per engine role
pnpm stack --engine
pnpm stack --split-engine-roles

# Cloud plan simulation
pnpm stack --plan starter

# Public tunnel for webhook testing
pnpm stack --tunnel
```

When started, you'll see the URL: `http://localhost:[port]`

To run a persistent topology from your checkout as local processes, with
env vars for each component, use [`rig`](../../../../scripts/experimental/rig/README.md).

## Capabilities

| Capability | Config or API | What it provides |
| --- | --- | --- |
| LocalStack S3 + auto bucket | `services: ['localstack']`, `env.N8N_EXTERNAL_STORAGE_S3_BUCKET_NAME` | Emulates S3 and Secrets Manager, auto-creates the configured bucket, and exposes `services.localstack.s3` (`S3Client`) |
| Azurite (Azure Blob) | `services: ['azurite']`, `env.N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME` | Emulates Azure Blob storage for binary and execution data, auto-creates the configured container, and exposes `services.azurite` (`AzuriteHelper`) with `services.azurite.blob` (`AzureBlobClient`) |
| Shared storage | `sharedStorage: true` | Mounts one writable storage directory (`N8N_STORAGE_PATH`) across mains, workers, and webhooks ([details](#shared-storage)) |
| Redis 7 / Valkey / Redis Cluster | Queue mode (`mains > 1`, `workers`, or `webhooks`), `engine: 'container'`, `redisTls`/`redisAcl`, `services: ['redis']`, or `services: ['redisCluster']` | Defaults to pinned Redis 7 (`redis:7.4.12-alpine`), swaps to Valkey via `TEST_IMAGE_REDIS`, or starts a 3-node Redis Cluster (`QUEUE_BULL_REDIS_CLUSTER_NODES`) |
| Private-CA TLS & Redis ACL | `postgresTls`, `redisTls`, `redisAcl`, `N8N_PROTOCOL=https`, `tlsProxy`, `customCaCerts` | Generates ephemeral private CAs for Postgres TLS, Redis TLS + ACL, native HTTPS readiness, private-CA HTTPS proxy, and `/opt/custom-certificates` trust ([details](#private-ca-tls-and-redis-acl)) |
| File config and env removal | `files`, `unsetEnv` | Copies files into n8n containers and removes merged env keys for `_FILE` config tests ([details](#file-based-configuration)) |
| Subpath routing | `pathPrefix: '/n8n/'` | Serves n8n under an absolute subpath behind Caddy ([details](#path-prefix)) |
| Container hardening, limits, platform | `user`, `n8nContainer` | Configures `readOnlyRootfs`, `tmpfs`, `platform`, `entrypoint`, `command`, `memoryBytes`, and `memorySwapBytes` ([details](#container-hardening)) |
| In-place image swap | `stack.replaceN8N()`, `image`, `userHomeHostDir` | Replaces a single-main container image on the same network, port, and persisted data (Postgres or `userHomeHostDir`) for upgrade and rotation tests |
| K3s Helm profiles | `createHelmStack()`, `upgradeHelmRelease()`, `pnpm stack:helm` | Deploys `n8n-io/n8n-hosting` chart profiles (`standalone`, `minimal`, `multi-main`, `webhook-processor`, `s3`, `upgrade`) in K3s ([Helm guide](HELM-TESTING.md)) |

## Using in Playwright Tests

### Basic Test

```typescript
import { test, expect } from '../fixtures/base';

test('my test', async ({ n8n }) => {
  await n8n.page.goto('/workflow/new');
  // ...
});
```

### Enabling Services

Use `test.use()` to request services:

```typescript
// Single service
test.use({
  capability: {
    services: ['mailpit'],
  },
});

// Multiple services
test.use({
  capability: {
    services: ['mailpit', 'keycloak', 'victoriaLogs', 'victoriaMetrics', 'vector'],
  },
});

// Queue mode with services
test.use({
  capability: {
    mains: 2,
    workers: 1,
    services: ['victoriaLogs', 'victoriaMetrics', 'vector'],
  },
});
```

### Using Service Helpers

Services provide type-safe helpers via `n8nContainer.services.*`:

```typescript
test('email test', async ({ n8nContainer }) => {
  // Wait for email
  const email = await n8nContainer.services.mailpit.waitForMessage({
    to: 'test@example.com',
  });
  expect(email.subject).toBe('Welcome');
});

test('source control', async ({ n8nContainer }) => {
  // Create git repo
  const repo = await n8nContainer.services.gitea.createRepo('my-repo');
  await repo.createBranch('develop');
});

test('metrics', async ({ n8nContainer }) => {
  // Query Prometheus metrics
  const result = await n8nContainer.services.observability.metrics.query('up');
  expect(result[0].value).toBe(1);
});
```

### Capability Shortcuts

Common combinations have shortcuts in `fixtures/capabilities.ts`:

```typescript
// Instead of: { services: ['mailpit'] }
test.use({ capability: 'email' });

// Instead of: { services: ['keycloak'] }
test.use({ capability: 'oidc' });

// Instead of: { services: ['gitea'] }
test.use({ capability: 'source-control' });
```

### File-Based Configuration

The `files` option adds files to each main, worker, and webhook container.
Use `unsetEnv` to remove variables after the stack merges its defaults and overrides.
This lets n8n read a value from a `_FILE` variable when the stack normally sets the direct variable.

```typescript
test.use({
  capability: {
    files: [{ target: '/tmp/encryption-key', content: 'test-key-from-file' }],
    env: { N8N_ENCRYPTION_KEY_FILE: '/tmp/encryption-key' },
    unsetEnv: ['N8N_ENCRYPTION_KEY'],
  },
});
```

### Shared Storage

Use `sharedStorage` to give the mains, workers, and webhook processors one writable storage directory.
The stack sets `N8N_STORAGE_PATH` to the mount path and removes the directory when it stops.
In queue mode, set `N8N_DEFAULT_BINARY_DATA_MODE` in `env` to override the `filesystem` default.

```typescript
test.use({ capability: { workers: 1, sharedStorage: true } });
```

### Container Hardening

Use `n8nContainer` to configure the main, worker, and webhook containers.
Set `readOnlyRootfs` to make the root filesystem read-only.
Use `tmpfs` to give the runtime user writable paths.
Mount `/home/node` so n8n can write its settings and editor asset cache.

Use a writable root filesystem if the stack copies files through `files`, a service such as Keycloak, or `engine: 'container'`.
Keep copied files outside tmpfs mount paths. Docker mounts tmpfs after Testcontainers copies the files, so the mount hides files at or below its path.
The stack treats `/var/run` and `/run` as the same path. Use resolved paths for other symlinks in the image.

Set `platform` to select a Docker image platform, such as `linux/arm64`.
Set `image` to a platform-specific tag or digest that is available on the Docker daemon.
The stack does not pull the image when `platform` is set, because that pull can change a tag that other stacks use.

Set `entrypoint` and `command` to override the image `ENTRYPOINT` and `CMD`.
Worker and webhook containers append their subcommand (`worker`, `webhook`) to `command`.

Set `memoryBytes` and `memorySwapBytes` to enforce exact byte limits on `HostConfig.Memory` and `HostConfig.MemorySwap`.
`memoryBytes` overrides `resourceQuota.memory` (in GiB).
To disable swap, set `memorySwapBytes` equal to `memoryBytes`, or to the byte equivalent of `resourceQuota.memory` (`Math.ceil(resourceQuota.memory * 1024 ** 3)`).
Set `memorySwapBytes` to `-1` for unlimited swap.

```typescript
test.use({
  capability: {
    user: '12345:0',
    env: { N8N_USER_FOLDER: '/home/node' },
    n8nContainer: {
      readOnlyRootfs: true,
      tmpfs: {
        '/home/node': 'rw,uid=12345,gid=0,mode=0700',
        '/tmp': 'rw,mode=1777',
      },
    },
  },
});
```

### Path Prefix

Set `pathPrefix` to serve n8n under an absolute subpath such as `/n8n/`.
Caddy strips the prefix before it forwards requests to n8n.
The stack includes the prefix and a trailing slash in `baseUrl`.
Use relative paths to resolve URLs against `baseUrl`.
Use `n8n-playwright/containers` for prefixed tests. The standard `n8n-playwright` fixture sends root-relative requests, which Caddy rejects with HTTP 404.

```typescript
import { test } from 'n8n-playwright/containers';

test.use({ capability: { pathPrefix: '/n8n/' } });
```

### Private-CA TLS and Redis ACL

All TLS and Redis ACL options are off by default.

- `createPrivateCa()` and `createUntrustedCa()` generate ephemeral root CAs and leaf certificates with container hostname SANs. Call `cleanup()` when you create a CA directly.
- `postgresTls`: Pass `true` or `{ ca, subjectAltNames, requireTls }` to run PostgreSQL with `ssl=on` and `DB_POSTGRESDB_SSL_*` pointing at the private CA. Incompatible with `postgres: false`. When `requireTls` is `true` (default), it also installs a `pg_hba.conf` that requires `hostssl` (rejecting plaintext TCP) and is incompatible with `postgresExporter` and with `engine: 'in-process'` unless you provide `env.N8N_ENGINE_DATABASE_URL`. Set `requireTls: false` to allow plaintext TCP alongside TLS.
- `redisTls`: Pass `true` or `{ ca, subjectAltNames, port }` to run standalone Redis on TLS only (`--port 0 --tls-port 6380`) with `QUEUE_BULL_REDIS_TLS=true` and `NODE_EXTRA_CA_CERTS`. Incompatible with `redisCluster`, `keycloak` (both set `NODE_EXTRA_CA_CERTS`), and `external: true`. On single-main non-queue stacks without `engine: 'container'`, this configures only the Redis cache; enable queue mode (`workers >= 1`, `mains > 1`, or `webhooks > 0`) to exercise Bull queue connections.
- `redisAcl`: Pass `true` or `{ username, password }` to disable the `default` Redis user and configure `QUEUE_BULL_REDIS_USERNAME` and `QUEUE_BULL_REDIS_PASSWORD`. Incompatible with `redisCluster`. On single-main non-queue stacks without `engine: 'container'`, this configures only the Redis cache; enable queue mode to exercise Bull queue connections.
- Native HTTPS readiness: When `env` sets `N8N_PROTOCOL=https` together with `N8N_SSL_KEY` and `N8N_SSL_CERT`, the stack builds `https://` URLs (`baseUrl`, `WEBHOOK_URL`, `mainUrls`, `internalMainUrls`, and main/webhook `processUrls`) and probes `/healthz/readiness` over HTTPS while accepting the test private CA. Worker readiness stays HTTP. Incompatible with the Caddy load balancer (`mains > 1`, `webhooks > 0`, `pathPrefix`, or `services: ['loadBalancer']`) and HTTP-only sidecars (`victoriaMetrics`, `ngrok`, `cloudflared`). Because main listens only on HTTPS when native HTTPS is active, pass `customCaCerts` if in-stack callers (such as HTTP Request nodes dialing `internalMainUrls`) must verify a private-CA server certificate.
- `tlsProxy`: Pass `true` or `{ ca, hostname, subjectAltNames, port, mountCaCert }` to start a private-CA HTTPS target on `stack.tlsProxy` (Caddy, default `https://tls-proxy:8443`). Does not set `NODE_EXTRA_CA_CERTS` or `NODE_TLS_REJECT_UNAUTHORIZED`. Set `mountCaCert: true` or pass `customCaCerts` to mount PEM certificates into `/opt/custom-certificates` from an ephemeral container-writable directory so `c_rehash` trusts the CA at startup.
- When the stack generates an ephemeral CA (`postgresTls: true`, `redisTls: true`, `tlsProxy: true`) or mounts `/opt/custom-certificates`, `stack.stop()` removes the temporary certificate directories automatically.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        Test Code                             │
│   n8nContainer.services.gitea.createRepo('my-repo')         │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                         N8NStack                             │
│   services: ServiceHelpers  ← Proxy with lazy instantiation │
│   baseUrl, stop(), findContainers()                         │
└─────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┼───────────────┐
              ▼               ▼               ▼
      ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
      │ GiteaHelper │ │MailpitHelper│ │ Observability│
      └─────────────┘ └─────────────┘ └─────────────┘
              │               │               │
              ▼               ▼               ▼
      ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
      │  Container  │ │  Container  │ │  Container  │
      └─────────────┘ └─────────────┘ └─────────────┘
```

### Key Concepts

| Concept | Description |
|---------|-------------|
| **Service** | Container definition with `start()`, optional `env()`, optional helper |
| **Registry** | Central manifest of all services (`services/registry.ts`) |
| **Stack** | Orchestrator that builds the environment from config |
| **Helper** | Type-safe API for interacting with a service in tests |

### Service Activation

Services activate in two ways:

| Mode | When | Example |
|------|------|---------|
| **Auto-start** | Service has `shouldStart()` returning true | Redis auto-starts in queue mode |
| **User-enabled** | Listed in `services: []` array | `services: ['mailpit']` |

## Adding a New Service

### Do I Need a Helper?

Helpers let tests interact with a service **outside of the n8n UI**. Ask yourself:

> "Will tests need to arrange or assert data in this service directly?"

| Scenario | Helper Needed? | Example |
|----------|---------------|---------|
| **Test arrangement** - Set up data before test | Yes | Create a git repo before testing source control sync |
| **Test assertion** - Verify side effects | Yes | Check an email was sent after workflow execution |
| **Infrastructure only** - n8n connects, tests don't | No | PostgreSQL, Redis - n8n uses them, tests don't touch them |
| **Observability** - Query metrics/logs | Yes | Assert memory usage, check for error logs |

**Examples:**

```typescript
// Mailpit helper - ARRANGE: no emails exist, ASSERT: email was sent
const emails = await n8nContainer.services.mailpit.getMessages();
expect(emails).toHaveLength(1);

// Gitea helper - ARRANGE: create repo before test
const repo = await n8nContainer.services.gitea.createRepo('test-repo');
// Now test source control connection via UI

// Observability helper - ASSERT: check metrics after load test
const memory = await n8nContainer.services.observability.metrics.query('process_resident_memory_bytes');
expect(memory[0].value).toBeLessThan(500_000_000);

// Redis/Postgres - no helper needed, n8n connects automatically
// Tests don't need to interact with these directly
```

**Rule of thumb:** If you'd otherwise need `docker exec` or raw HTTP calls in your test, you need a helper.

### Minimal Service (No Helper)

**1. Create `services/my-service.ts`:**

```typescript
import { GenericContainer, Wait } from 'testcontainers';
import type { Service, ServiceResult } from './types';

const HOSTNAME = 'myservice';
const PORT = 8080;

export interface MyServiceMeta {
  host: string;
  port: number;
}

export type MyServiceResult = ServiceResult<MyServiceMeta>;

export const myService: Service<MyServiceResult> = {
  description: 'My service description',

  async start(network, projectName) {
    const container = await new GenericContainer('myimage:latest')
      .withNetwork(network)
      .withNetworkAliases(HOSTNAME)
      .withExposedPorts(PORT)
      .withWaitStrategy(Wait.forListeningPorts())
      .withLabels({
        'com.docker.compose.project': projectName,
        'com.docker.compose.service': HOSTNAME,
      })
      .withName(`${projectName}-${HOSTNAME}`)
      .withReuse()
      .start();

    return {
      container,
      meta: { host: HOSTNAME, port: PORT },
    };
  },

  // Optional: env vars for n8n
  env(result) {
    return {
      MY_SERVICE_HOST: result.meta.host,
      MY_SERVICE_PORT: String(result.meta.port),
    };
  },
};
```

**2. Register in `services/types.ts` and `services/registry.ts`:**

```typescript
// types.ts - add to SERVICE_NAMES array
export const SERVICE_NAMES = [
  // ...existing
  'myService',
] as const;

// registry.ts - add to services object
import { myService } from './my-service';

export const services: Record<ServiceName, Service<ServiceResult>> = {
  // ...existing
  myService,
};
```

**Done.** Use with `services: ['myService']` in tests.

> **Note:** The `ServiceName` type is derived from `SERVICE_NAMES`, and `Record<ServiceName, ...>` ensures the registry includes all services. TypeScript will error if they're out of sync.

### Service With Helper

Add a helper class and factory to the service file:

```typescript
// ... service definition from above ...

// Helper class
export class MyServiceHelper {
  constructor(
    private readonly container: StartedTestContainer,
    private readonly meta: MyServiceMeta,
  ) {}

  async doSomething(): Promise<string> {
    // Interact with the service
    const response = await fetch(`http://${this.container.getHost()}:${this.container.getMappedPort(PORT)}/api`);
    return response.text();
  }
}

// Factory function
export function createMyServiceHelper(ctx: HelperContext): MyServiceHelper {
  const result = ctx.serviceResults.myService;
  if (!result) {
    throw new Error('MyService not running. Add services: ["myService"] to test.use()');
  }
  return new MyServiceHelper(result.container, result.meta as MyServiceMeta);
}

// Type registration (enables autocomplete)
declare module './types' {
  interface ServiceHelpers {
    myService: MyServiceHelper;
  }
}
```

**Register in `services/types.ts` and `services/registry.ts`:**

```typescript
// types.ts - add to SERVICE_NAMES array
export const SERVICE_NAMES = [
  // ...existing
  'myService',
] as const;

// registry.ts - add service and helper factory
import { myService, createMyServiceHelper } from './my-service';

export const services = { ...existing, myService };
export const helperFactories = { ...existing, myService: createMyServiceHelper };
```

**Use in tests:**

```typescript
test('my test', async ({ n8nContainer }) => {
  const result = await n8nContainer.services.myService.doSomething();
});
```

### Optional: Add Capability Shortcut

In `fixtures/capabilities.ts`:

```typescript
export const CAPABILITIES = {
  // ...existing
  'my-capability': { services: ['myService'] },
};
```

Now usable as `test.use({ capability: 'my-capability' })`.

## Available Services

| Service | Helper | Description |
|---------|--------|-------------|
| `postgres` | ✓ | PostgreSQL database (version from `postgres-versions.json`, opt-in `postgresTls`) |
| `redis` | ✓ | Standalone Redis 7 (override via `TEST_IMAGE_REDIS`, for example Valkey; opt-in `redisTls` and `redisAcl`) |
| `redisCluster` | ✓ | 3-node Redis Cluster for queue mode (`QUEUE_BULL_REDIS_CLUSTER_NODES`) |
| `mailpit` | ✓ | Email testing (SMTP + UI) |
| `gitea` | ✓ | Git server for source control |
| `gym` | ✓ | [AI Gym](#ai-gym) for Slack and Anthropic API tests |
| `keycloak` | ✓ | OIDC/SSO provider |
| `victoriaLogs` | - | VictoriaLogs for log storage |
| `victoriaMetrics` | - | VictoriaMetrics for metrics |
| `vector` | - | Vector log collector (depends on victoriaLogs) |
| `tracing` | ✓ | Jaeger for distributed tracing |
| `kafka` | ✓ | Kafka broker for message queue testing |
| `localstack` | ✓ | AWS emulator for Secrets Manager and S3 (auto-creates `N8N_EXTERNAL_STORAGE_S3_BUCKET_NAME`) |
| `azurite` | ✓ | Azure Blob Storage emulator (auto-creates `N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME`) |
| `mockServer` | - | Direct HTTP endpoint without global proxy settings |
| `proxy` | - | HTTP proxy (MockServer) |
| `taskRunner` | - | External task runner |
| `engineTaskRunner` | - | External task runner for the engine container, or the `step-worker` container with `splitEngineRoles` (auto-starts with `engine: 'container'`) |
| `loadBalancer` | - | Caddy for multi-main, webhook processors, or a path prefix |
| `cloudflared` | - | Cloudflare Tunnel for public webhook URLs |
| `litellm` | - | OpenAI-compatible AI gateway (LiteLLM) with four logins |

**Note:** For observability (logs + metrics), enable all three: `['victoriaLogs', 'victoriaMetrics', 'vector']`.
The `observability` capability shortcut handles this automatically: `test.use({ capability: 'observability' })`.

## AI Gym

Use an image that has the standalone `ai-gym` executable as its entry point.
The default is `n8n-gym:local`. Set `TEST_IMAGE_GYM` to use another image.
The npm package contains a native Node.js addon, not this executable.

For a local build, run these commands in the AI Gym source tree with Zig 0.17.0
(tested at `5383d9dfd8b51480adce8d49db8115faae0e797b`). Use `x86_64-linux-musl`
instead for an AMD64 Docker host.

```bash
zig build -Doptimize=ReleaseSafe -Dtarget=aarch64-linux-musl -Dstrip=true
docker build -t n8n-gym:local -f - zig-out/bin <<'EOF'
FROM scratch
COPY ai-gym /ai-gym
ENTRYPOINT ["/ai-gym"]
EOF
```

From `packages/quality/environments/containers`, run `pnpm stack --services gym`.
For Playwright, set `test.use({ capability: 'gym' })`. The stack pins `slack.com`
and `api.anthropic.com` to the Gym container address. It installs the Gym CA
in the n8n containers.
The reference server works with the default Docker security profile.
Do not use external mode, the global `proxy` service, Keycloak or Redis TLS with Gym.
The `mockServer` service provides a direct endpoint for a single credential. It does
not set a global proxy. Use it when a test must inspect a model request body.

The Playwright `gym` fixture creates one tenant per test and deletes it after the test.
Use `gym.slack` and `gym.anthropic` together to share that tenant. Each provider has its
own credential. To add a provider, define its hostname and helper in `services/gym/`
and register it in `services/gym/tenant.ts`.

For Slack workflows, import `test` and `expect` from the Playwright `fixtures/slack`
module. Request the `slack` fixture and pass `transform: slack.withCredential` when
you import the workflow. The fixture creates channel `C12345678`. Use
`slack.createChannel(id, name)` for another channel and `slack.getMessages(id)` to
read its messages. For Send and Wait, call `slack.deliveredBlocks()` after the
workflow enters the waiting state. The fixture deletes the credential and tenant
after each test.

To route another provider, add its API hostnames to `n8nHostnames` in the service
metadata. The stack pins these names on the mains, workers, webhooks and engine.

## AI Gateway (LiteLLM)

Use this service to test nodes against an OpenAI-compatible AI gateway, for
example with the Custom Model Endpoint credential. LiteLLM is an open-source AI
gateway. A small Caddy proxy in front of it adds the logins that LiteLLM does
not have.

```bash
pnpm --filter n8n-containers services --services litellm
```

The first start downloads about 2.5 GB. Each start takes about one minute. The
summary shows the base URL and the login for each method:

| Login | Base URL | Value |
|-------|----------|-------|
| Bearer token | `http://localhost:4000/v1` | Key `sk-n8n-test-gateway` |
| API key in header | `http://localhost:4000/v1` | Header `Ocp-Apim-Subscription-Key`, key `sk-n8n-test-gateway` |
| Basic auth | `http://localhost:4001/basic/v1` | User `n8n`, password `test-password` |
| None | `http://localhost:4001/none/v1` | No login |

The ports listen on 127.0.0.1 only. This service has no OAuth2 client
credentials login. Test that login against a real identity provider, for
example Azure OpenAI with Microsoft Entra ID.

Stop the gateway with `pnpm --filter n8n-containers services:clean`. This
command removes the containers whose names start with `n8n-svc-`, which is the
default for `pnpm services`. If you started the gateway with `--name <name>`,
remove it with `docker rm -f <name>-litellm <name>-litellm-front-door`.

### Models

- `mock-model` is always available. It returns a fixed reply, also as a stream.
  It costs nothing.
- To add a real model, set the variables below before you start the service.
  The gateway then serves an Azure OpenAI deployment under its deployment name.
  It signs in to Microsoft Entra ID with a client secret. The app registration
  needs the "Cognitive Services OpenAI User" role on the resource.

| Variable | Value |
|----------|-------|
| `LITELLM_AZURE_API_BASE` | The resource URL, for example `https://<resource>.openai.azure.com` |
| `LITELLM_AZURE_DEPLOYMENT` | The deployment name |
| `LITELLM_AZURE_TENANT_ID` | The directory (tenant) ID |
| `LITELLM_AZURE_CLIENT_ID` | The application (client) ID |
| `LITELLM_AZURE_CLIENT_SECRET` | The client secret |
| `LITELLM_AZURE_API_VERSION` | Optional. The default is `2025-03-01-preview` |

Set all five required variables, or none. Do not write the secret to a file.
Type it into the shell instead:

```bash
read -rs LITELLM_AZURE_CLIENT_SECRET && export LITELLM_AZURE_CLIENT_SECRET
```

### Known limits

- LiteLLM runs without a database. A request with a wrong key gets 400
  "No connected db", not 401. A request with no key gets 401.
- LiteLLM logs "Could not identify azure model" on each Azure call. The calls
  work. LiteLLM does not guess the model from the deployment name, so it tracks
  no cost.
- The default image pre-pull in CI skips this image. Pull it with
  `pnpm --filter n8n-containers exec tsx pull-test-images.ts litellm`.

## CLI Options

| Option | Description |
|--------|-------------|
| `--postgres` | Use PostgreSQL instead of SQLite |
| `--queue` | Enable queue mode (adds Redis + PostgreSQL) |
| `--mains <n>` | Number of main instances |
| `--workers <n>` | Number of worker instances |
| `--plan <name>` | Cloud plan preset (trial, starter, pro-1, pro-2, enterprise) |
| `--name <name>` | Custom project name for parallel runs |
| `--env KEY=VALUE` | Set environment variables |
| `--observability` | Enable metrics/logs stack |
| `--tracing` | Enable tracing stack (Jaeger) |
| `--tunnel` | Enable Cloudflare Tunnel for public webhook URLs |
| `--oidc` | Enable Keycloak |
| `--source-control` | Enable Gitea |
| `--mailpit` | Enable email testing (Mailpit) |

## Telemetry

Container stack telemetry tracks startup timing, configuration, and runner info. Useful for monitoring CI performance and debugging slow stacks.

### Environment Variables

| Variable | Description |
|----------|-------------|
| `QA_METRICS_WEBHOOK_URL` | POST telemetry JSON to this URL |
| `CONTAINER_TELEMETRY_VERBOSE` | Set to `1` for JSON output to console |

### What's Collected

```typescript
{
  timestamp: string;              // ISO timestamp
  git: { sha, branch, pr? };      // Git context from CI env vars
  ci: { runId, job, workflow };   // GitHub Actions context
  runner: { provider, cpuCores, memoryGb };  // github | blacksmith | local
  stack: { type, mains, workers, postgres, services };
  timing: { total, network, n8nStartup, services: Record<string, number> };
  containers: { total, services, n8n };
  success: boolean;
  errorMessage?: string;
}
```

### Usage

```bash
# Verbose output locally
CONTAINER_TELEMETRY_VERBOSE=1 pnpm stack

# Send to webhook (CI)
QA_METRICS_WEBHOOK_URL=https://n8n.example.com/webhook/telemetry
```

## Cleanup

```bash
# Remove all containers and networks
pnpm stack:clean:all
```

## Tips

- **Container Reuse**: Set `TESTCONTAINERS_REUSE_ENABLE=true` for faster restarts
- **Parallel Testing**: Use `--name` to run multiple stacks without conflicts
- **Custom Image**: Set `TEST_IMAGE_N8N=n8nio/n8n:dev` to use a different image
- **Multi-Main**: Requires queue mode and license key in `N8N_LICENSE_ACTIVATION_KEY`
- **Using podman**: This does not work with podman out of the box - you need to ensure testcontainers is set correctly [https://podman-desktop.io/tutorial/testcontainers-with-podman](https://podman-desktop.io/tutorial/testcontainers-with-podman)
