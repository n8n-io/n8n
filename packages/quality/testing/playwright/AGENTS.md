# Playwright instructions

Read the [quality](../../AGENTS.md) instructions first. Use the [suite map](README.md#choose-a-suite) to choose a project.

## Place suites and shared tooling

- Efficiency suites can live in `../../efficiency/` and reuse the `n8n-playwright` exports.
- Keep shared reporting and lifecycle fixtures in this package. Do not import the product configuration from another workspace.

- Keep product UI and API journeys in `tests/e2e/`.
- Keep database, queue, multi-main, encryption, and process lifecycle tests in `tests/infrastructure/`.
- Keep published-image deployment compatibility cells in `tests/deployment/` (`test:deployment`). Call `createN8NStack` directly (do not use `fixtures/sut.ts`).
- Keep external-URL browser smoke journeys in `tests/smoke/` (`test:smoke`). Target an already-running instance via `N8N_BASE_URL` without `n8n-containers`, `fixtures/sut.ts`, or `/rest/e2e/*` calls.
- Keep K3s Helm topology tests in `tests/helm/` (`test:helm`). Test unreleased n8n builds and in-app behavior only; leave chart-only checks to `n8n-io/n8n-hosting`.
- Reuse `DeploymentProbe` from `tests/deployment/probe.ts` for API-only deployment and Helm specs. Do not write a new REST probe. Do not add unit tests for `probe.ts`; nightly cell and Helm runs exercise it directly.
- Keep Playwright-backed memory and canvas checks in `tests/performance/`. Keep infrastructure load specs in `tests/infrastructure/benchmarks/`.
- Keep local-only container benchmarks in `tests/infrastructure/benchmarks-local/`.
- Keep pure fixture logic tests next to the code as `*.test.ts`. Run them with `test:unit`. Use product specs to exercise the fixtures.
- Use Playwright when tests need its browser, worker lifecycle, project matrix, fixtures, or managed containers. Use Vitest for browser-free tests that need none of these.

## Write isolated tests

- Start UI journeys with `n8n.start.*`. Keep selectors in page objects.
- Create test data through API helpers. Use `nanoid()` for unique names. Assert by identity rather than count.
- Give each test independent state. Use `n8n.start.withUser()` for another browser user and `api.createApiForUser()` for another API user.
- Most specs need no `test.use()`. See [what a spec needs](docs/ORCHESTRATION.md#choose-what-a-spec-needs) before you add one. Put it at file scope.
- Tag a test with `@db:reset` when it needs an empty database. The tag works only in container projects.
- Set `N8N_USER_FOLDER` to a test-owned directory before importing n8n settings. Remove only paths the test created.

See [test-writing patterns](docs/TESTING_PATTERNS.md) for examples and [accessibility checks](docs/ACCESSIBILITY.md) for axe and landmark tests.

## Check changes

Run focused checks from this package:

```bash
pnpm test:unit
pnpm lint
pnpm typecheck
pnpm janitor
```

Run the changed Playwright spec with its project. Build the n8n image first when a container test must include product-code changes. See the [suite map](README.md#choose-a-suite) for commands.

The [Janitor guide](../janitor/README.md) explains its rules and baseline. When you commit a Janitor-related fix, use `pnpm janitor tcr --execute`. Do not manually commit those fixes. Update `.janitor-baseline.json` separately after fixing violations.

See the [orchestration guide](docs/ORCHESTRATION.md) when a change affects test distribution or shards.
