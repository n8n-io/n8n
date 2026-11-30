# External-URL browser smoke suite

Fast Chromium Playwright smoke suite that targets any already-running n8n instance through `N8N_BASE_URL` (default `http://localhost:5678`). It uses zero `n8n-containers` fixtures, zero `fixtures/sut.ts` wiring, zero `/rest/e2e/*` calls, and 0 retries so the same specs run unmodified against local containers, self-hosted Docker Compose, Cloud runtime profiles, and published release images.

## Journeys covered

| Spec | O2 KR1 user journeys |
| --- | --- |
| `01-auth-and-editor.spec.ts` | Bootstrap owner on a fresh instance or sign in with configured credentials; verify workflow editor canvas loads |
| `02-workflow-authoring-and-execution.spec.ts` | Create and save a workflow from the editor UI; run a multi-item workflow with JS Code, expressions, previous node data (`$('Seed Items').item.json`), `If` branching, and `Merge`; inspect NDV output and Executions history |
| `03-credentials-and-http-request.spec.ts` | Create a `Header Auth` credential in the Credentials UI and run an authenticated HTTP Request workflow against a controlled echo webhook (or `SMOKE_EXTERNAL_URL`) |
| `04-production-webhook-lifecycle.spec.ts` | Verify inactive webhook returns 404; publish workflow in editor UI; trigger production webhook and verify response + execution history; unpublish in UI and verify webhook returns 404 |
| `05-scheduled-workflow.spec.ts` | Publish a short-interval (2s) Schedule Trigger workflow in editor UI; verify automatic scheduled execution completes and appears in Executions history; unpublish cleanly |
| `06-error-handling-and-recovery.spec.ts` | Trigger an intentional failure (`Stop and Error`) and verify failed execution in history; disable failing step and re-run to recover; run a `continueErrorOutput` recovery branch to success |
| `07-assistant.spec.ts` | Verify n8n Assistant panel and response when `SMOKE_ASSISTANT_ENABLED=true` and AI credentials are configured; fail if `SMOKE_ASSISTANT_ENABLED=true` with no Assistant enabled; skip cleanly with a `skip-reason` annotation when `SMOKE_ASSISTANT_ENABLED` is unset or AI credentials are absent |
| `08-restart-persistence-pre.spec.ts` | `@smoke:pre-restart` seeds a workflow, credential, and execution before restart |
| `09-restart-persistence-post.spec.ts` | `@smoke:post-restart` verifies the seeded workflow, credential, and execution survive restart and that the restarted instance executes workflows cleanly |

## Run locally against a published n8n container

Start a published container with persistent storage on port `5678`:

```bash
docker run -d --name n8n-smoke \
  -p 5678:5678 \
  -e N8N_SECURE_COOKIE=false \
  -v n8n-smoke-data:/home/node/.n8n \
  ghcr.io/n8n-io/n8n:nightly
```

Wait for readiness:

```bash
curl -sf http://localhost:5678/healthz/readiness
```

Run phase 1 of the smoke suite (journeys 1–7 plus the `@smoke:pre-restart` seed; excludes `@smoke:post-restart` so restart persistence never reports a false pass without a restart):

```bash
N8N_BASE_URL=http://localhost:5678 pnpm --filter n8n-playwright test:smoke
```

Because phase 1 runs `@smoke:pre-restart`, it intentionally leaves the seeded restart workflow, credential, execution, and state file in place until the post-restart phase runs and cleans them up. If you run standalone without restarting n8n, exclude the seed with `--grep-invert @smoke:pre-restart`.

## Verify restart persistence across a real container restart

Run phase 1 (all journeys plus the pre-restart seed), restart n8n, wait for readiness, and run phase 2 with `SMOKE_PHASE=post-restart`:

```bash
N8N_BASE_URL=http://localhost:5678 pnpm --filter n8n-playwright test:smoke
docker restart n8n-smoke
until curl -sf http://localhost:5678/healthz/readiness > /dev/null; do sleep 1; done
SMOKE_PHASE=post-restart N8N_BASE_URL=http://localhost:5678 pnpm --filter n8n-playwright test:smoke
```

You can also run only the restart persistence pair using `SMOKE_PHASE`:

```bash
SMOKE_PHASE=pre-restart N8N_BASE_URL=http://localhost:5678 pnpm --filter n8n-playwright test:smoke
docker restart n8n-smoke
until curl -sf http://localhost:5678/healthz/readiness > /dev/null; do sleep 1; done
SMOKE_PHASE=post-restart N8N_BASE_URL=http://localhost:5678 pnpm --filter n8n-playwright test:smoke
```

Clean up the local container and volume when done:

```bash
docker rm -f n8n-smoke && docker volume rm n8n-smoke-data
```

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `N8N_BASE_URL` | `http://localhost:5678` | Target n8n origin / host root (without a subpath prefix) for browser navigation, REST calls, and webhook requests |
| `SMOKE_OWNER_EMAIL` | `smoke-owner@example.com` | Owner email used to bootstrap a fresh instance or sign in to an existing one |
| `SMOKE_OWNER_PASSWORD` | `SmokeTest123!` | Owner password used for setup and sign-in |
| `SMOKE_OWNER_FIRST_NAME` | `Smoke` | Owner first name used during fresh-instance setup |
| `SMOKE_OWNER_LAST_NAME` | `Owner` | Owner last name used during fresh-instance setup |
| `SMOKE_EXTERNAL_URL` | _(unset)_ | Optional controlled HTTP header-echo endpoint for the HTTP Request credential test. It must return JSON containing the received request headers under `headers` or `request.headers` (for example, `https://httpbin.org/headers` or an echo container) so the test verifies the `x-smoke-auth` credential header. When unset, the test creates a local echo webhook on the target instance. Set this if `N8N_SSRF_PROTECTION_ENABLED=true` blocks loopback requests |
| `SMOKE_INTERNAL_BASE_URL` | `urlBaseWebhook` from `/rest/settings` (fallback: `N8N_BASE_URL`) | Optional base URL that n8n uses from inside its container to reach its own echo webhook |
| `SMOKE_ASSISTANT_ENABLED` | `false` | Set to `true` to run n8n Assistant verification (fails if Assistant is disabled on the target; skips cleanly with an explicit annotation when unset or when AI credentials are absent) |
| `SMOKE_PHASE` | _(unset)_ | Phase selector (`pre-restart` or `post-restart`; any other non-empty value fails fast). When unset, `test:smoke` runs phase 1 (journeys 1–7 plus `@smoke:pre-restart`) and excludes `@smoke:post-restart`. `SMOKE_PHASE=post-restart` is the only supported switch to run `@smoke:post-restart` |
| `SMOKE_STATE_FILE` | `<tmpdir>/n8n-smoke-restart-state-<hash>.json` | Optional path where `@smoke:pre-restart` saves seeded IDs for `@smoke:post-restart` |
| `SMOKE_CHANNEL` | `local` (annotation default) | Release channel annotation (`master` or `3.x` in CI). When both `SMOKE_CHANNEL` and `SMOKE_PROFILE` are set, the Playwright project and Currents group name becomes `smoke · <channel> · <profile>`; otherwise the project name is `smoke` |
| `SMOKE_PROFILE` | `external` (annotation default) | Deployment profile annotation (`compose` or `cloud-runtime` in CI). Combined with `SMOKE_CHANNEL` when both are set |

## CI workflow

`.github/workflows/test-release-smoke.yml` ("Test: Release smoke") runs nightly after `Docker: Build and Push` (`master`) and `Build: v3 Nightly Docker Images` (`3.x`), and supports manual `workflow_dispatch` and reusable `workflow_call` invocations. On `master` and `3.x` without explicit image overrides, it resolves and pins the GHCR digests for `n8n`, `n8n-pc`, `runners`, and `runners-distroless`, then runs both profile jobs in parallel against the exact same `tests/smoke/` suite. When a `workflow_call` caller passes any `*_image` input (on `master`, `3.x`, or a custom channel), channel defaults are disabled: callers must supply complete profile pair(s) (`n8n_image` + `runners_image`, `n8n_pc_image` + `runners_distroless_image`, or both), incomplete pairs fail fast in `resolve`, and each profile job runs only when its pair is resolved:

- **`compose` (`smoke · <channel> · compose`)**: Boots `docker/get-n8n-compose.yml` with the pinned `n8n` and `runners` images, waits for `/healthz` readiness, runs phase 1 (`01`–`08`), restarts `n8n`, and runs phase 2 (`09-restart-persistence-post.spec.ts` with `SMOKE_PHASE=post-restart`).
- **`cloud-runtime` (`smoke · <channel> · cloud-runtime`)**: Boots a standalone stack with the pinned `n8n-pc` and `runners-distroless` images using `CRT-02` launch settings (`1000:1000`, `/usr/local/bin/node /usr/local/bin/n8n`, `NODE_PATH=/usr/local/lib/node_modules`), `CRT-04` starter limits (`768 MiB` RAM, swap disabled, `0.5` CPU), and a persistent `/home/node/.n8n` volume. It waits for `/healthz` readiness and distroless runner broker registration, verifies the Cloud runtime container settings, runs phase 1 (`01`–`08`), restarts `n8n`, and runs phase 2 (`SMOKE_PHASE=post-restart`).

Both jobs tear down their stacks in `always()`, upload Playwright artifacts and container logs on failure, and report results with 0 retries to the `n8n-nightly-compatibility` Currents project (`tlfUav`).
