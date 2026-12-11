# Test environments

Use the [container stack](containers/README.md) to provide databases, queues, services, and deployment topologies for tests.

## Capabilities

| Capability | Details | Guide |
| --- | --- | --- |
| Object storage | LocalStack S3 (auto-creates `N8N_EXTERNAL_STORAGE_S3_BUCKET_NAME`) and Azurite Azure Blob (auto-creates `N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME`) | [Container stack](containers/README.md#capabilities) |
| Shared storage | `sharedStorage: true` mounts one writable `N8N_STORAGE_PATH` across mains, workers, and webhooks | [Shared storage](containers/README.md#shared-storage) |
| Queue backends | Standalone Redis 7 (override via `TEST_IMAGE_REDIS` for Valkey) and 3-node `redisCluster` | [Container stack](containers/README.md#capabilities) |
| Private-CA TLS and ACLs | `postgresTls`, `redisTls` + `redisAcl`, native HTTPS readiness, `tlsProxy`, and `customCaCerts` (`/opt/custom-certificates`) | [Private-CA TLS](containers/README.md#private-ca-tls-and-redis-acl) |
| Config and routing | `files` + `unsetEnv` for `_FILE` config, and `pathPrefix` subpath routing behind Caddy | [File config](containers/README.md#file-based-configuration), [Path prefix](containers/README.md#path-prefix) |
| Container hardening and swaps | `n8nContainer` (`readOnlyRootfs`, `tmpfs`, `platform`, `entrypoint`, `command`, `memoryBytes`, `memorySwapBytes`) and `stack.replaceN8N()` | [Container hardening](containers/README.md#container-hardening) |
| Kubernetes Helm profiles | K3s + `n8n-io/n8n-hosting` chart profiles (`standalone`, `minimal`, `multi-main`, `webhook-processor`, `s3`, `upgrade`) | [Helm testing](containers/HELM-TESTING.md) |

Use [`rig`](../../../scripts/experimental/rig/README.md) to run a local n8n topology from your checkout for manual testing.

Use the [Playwright harness](../testing/README.md) to run tests against these environments.
