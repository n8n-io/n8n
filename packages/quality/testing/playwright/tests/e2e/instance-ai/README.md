# Instance AI Playwright tests

These tests cover the `/instance-ai` UI and the end-to-end agent flow. The
chat basics spec uses [AI Gym](../../../../../environments/containers/README.md#ai-gym)
for scripted Anthropic replies. It requires the Gym image and does not use
`ANTHROPIC_API_KEY` or recordings. Other specs use MockServer for LLM replay.
Both setups use the sandbox service that the workflow builder requires.

### Sandbox service: hosted or local

Set `N8N_SANDBOX_SERVICE_URL` and `N8N_SANDBOX_SERVICE_API_KEY` and the stack
points n8n at that deployment and starts no sandbox containers. CI supplies both
as repository secrets, so internal runs use the hosted service.

The stack falls back to booting the local stack (cert bootstrap + API +
privileged dind runner + image load, a couple of minutes) when either:

- a var is missing — fork PRs get no secrets; or
- the deployment fails a preflight check. Before claiming the deployment, the
  `sandbox` service calls `GET /sandboxes` on it with a 10s timeout. Anything
  other than a 2xx — service down, DNS failure, no egress, revoked key — means
  the run uses local containers instead of going red. `/healthz` is deliberately
  *not* used: it is unauthenticated and returns a static 200, so it would pass
  with a wrong key.

Nothing else changes between the two paths: the provider is `n8n-sandbox`
either way. The stack logs which one it picked (`Using hosted: Sandbox service
(API + runner)`), and a failed preflight prints a warning — a GitHub Actions
`::warning::` annotation in CI, so a silent downgrade to the slow path is
visible in the run summary.

The preflight only covers stack startup. A deployment that dies mid-run still
fails the tests it was serving; the check narrows the window, it does not close
it.

## Two run modes

### CI / container mode (default)

Starts n8n and connects it to the sandbox service (hosted or local, see above).
For specs that use MockServer, the proxy either:

- **Replays** previously-recorded responses from `expectations/instance-ai/<test-slug>/`
  when no real Anthropic key is present (the default in CI).
- **Records** real Anthropic traffic into `expectations/...` when
  `ANTHROPIC_API_KEY` is set and `CI` is not (use this to refresh fixtures locally).

Run via:

```bash
pnpm test:container:sqlite tests/e2e/instance-ai
```

### Local-build mode (no docker, real Anthropic key)

Use this when iterating on instance-ai code and you want a fast feedback loop
against your local n8n build, without the docker proxy stack. Tests hit the
real Anthropic API directly — no recording, no replay.

```bash
cd packages/quality/testing/playwright
export ANTHROPIC_API_KEY=sk-ant-...
pnpm test:local:instance-ai
```

That's the whole setup. Extra args flow through to `playwright test`:

```bash
# Single file
pnpm test:local:instance-ai instance-ai-workflow-preview.spec.ts

# Grep
pnpm test:local:instance-ai --grep "preview"

# Multiple instances in parallel — each gets its own random port + temp DB
pnpm test:local:instance-ai --grep "preview" &
pnpm test:local:instance-ai --grep "sidebar"  &
wait

# Pin the port (e.g. for browser inspection at http://localhost:5680)
N8N_BASE_URL=http://localhost:5680 pnpm test:local:instance-ai --grep "preview"

# Headed browser for visual debugging
pnpm test:local:instance-ai --grep "preview" --headed
```

#### What `test:local:instance-ai` does

It's a thin wrapper over the generic
[`test:local:isolated`](../../../README.md#testlocalisolated--local-run-with-full-isolation)
runner that pre-fills the three env vars n8n needs to boot the instance-ai
module (`N8N_ENABLED_MODULES`, `N8N_INSTANCE_AI_MODEL`,
`N8N_INSTANCE_AI_MODEL_API_KEY`).

From the isolated runner you get:

- **Random free OS ports** for n8n + the task-runner broker, so multiple
  invocations don't collide.
- **Throwaway `N8N_USER_FOLDER`** under the OS temp dir, cleaned up on exit.
  `~/.n8n/database.sqlite` is never touched.
- **`PLAYWRIGHT_ALLOW_CONTAINER_ONLY=true`** so container-tagged (`@mode:*`,
  `@licensed`, and `@db:reset`) tests are selected by the local `e2e` project.
- **Self-managed n8n** with a `/rest/e2e/reset` readiness check that waits for
  the E2E controller, `PLAYWRIGHT_SKIP_WEBSERVER=true` to stop Playwright from
  spawning a duplicate, and process-group cleanup so `node ./n8n` doesn't get
  orphaned.

The `instanceAiProxySetup` fixture (`fixtures.ts`) detects the missing
`n8nContainer` and short-circuits all proxy + tool-trace setup, so every LLM
call goes straight to Anthropic.

> **Cost note:** Each run makes real Anthropic calls. Scope with `--grep` or
> a filename while iterating; reserve full-suite runs for fixture refreshes
> (see [Adding a new test](#adding-a-new-test) below).

## Adding a new test

1. Write the test against fixtures from `./fixtures` (not the base playwright
   fixture). The `instanceAiTestConfig` brings in the proxy and sandbox
   services plus the env vars n8n needs.
2. Iterate in **local-build mode** until the test passes against real
   Anthropic.
3. Refresh recorded expectations:
   ```bash
   ANTHROPIC_API_KEY=sk-ant-... pnpm test:container:sqlite \
     tests/e2e/instance-ai/<your-test>.spec.ts --workers 1
   ```
   Recording requires a real key + non-CI env. The `instanceAiProxySetup`
   fixture writes both `expectations/instance-ai/<slug>/<n>.json` (proxy
   responses) and `expectations/instance-ai/<slug>/trace.jsonl` (tool I/O for
   ID remapping during replay).
4. Commit the regenerated `expectations/` files alongside the test.

## Reference files

| File | Purpose |
|------|---------|
| `fixtures.ts` | `instanceAiTestConfig` capability + `instanceAiProxySetup` auto-fixture (record/replay/local). |
| `../../../pages/InstanceAiPage.ts` | Page object — locators for chat, timeline, preview iframe, etc. |
| `../../../scripts/run-local-instance-ai.mjs` | Wrapper that powers `pnpm test:local:instance-ai` — pre-fills instance-ai env vars over the generic runner. |
| `../../../scripts/run-local-isolated.mjs` | Generic runner (random port + temp DB) that powers `pnpm test:local:isolated`. |
| `expectations/instance-ai/<test-slug>/` | Per-test recordings — proxy responses + tool trace events. |
