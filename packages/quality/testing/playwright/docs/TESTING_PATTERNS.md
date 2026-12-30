# Write an isolated Playwright test

Use the [suite map](../README.md#choose-a-suite) to select a project before you add a test. Use Playwright when you need a browser, its worker lifecycle, or managed services. Use Vitest for browser-free unit tests.

## Start a UI journey

Use `n8n.start.*` so the page finishes loading before the test interacts with it. Create test data with API helpers when needed.

```typescript
test('opens a blank canvas', async ({ n8n }) => {
	await n8n.start.fromBlankCanvas();
	await expect(n8n.canvas.canvasPane()).toBeVisible();
});
```

Use `nanoid()` for parallel-safe test names. Assert by identity instead of list count. Use page objects for selectors.

## Act as another user

Create the user through the API. Use `n8n.start.withUser(user)` to get an isolated browser context. Use `api.createApiForUser(user)` when the test needs only an API context.

```typescript
const member = await api.publicApi.createUser({ role: 'global:member' });
const memberN8n = await n8n.start.withUser(member);
await memberN8n.navigate.toWorkflows();
```

## Configure an isolated environment

Most specs need no `test.use()`. Add `@db:reset` to a describe block when each test needs an empty database. This reset works only in container mode. See [Choose what a spec needs](ORCHESTRATION.md#choose-what-a-spec-needs) before you add a `capability`.

## Wait for the UI

The verified community node catalog and the version notifications are off in the projects that run `tests/e2e`. A spec that needs them sets the environment variable in its `capability`.

By default, Playwright records a trace and a video only on the first retry. The `coverage` project keeps both for each failed attempt. Use `--trace on` to record a trace of each test. It does not change the video setting.

An assertion can run before the app is ready. Use assertions that retry:

```typescript
// Reads the count one time, and can read 0
expect(await n8n.ndv.outputPanel.getSchemaItems().count()).toBeGreaterThan(0);

// Waits for the first item
await expect(n8n.ndv.outputPanel.getSchemaItems().first()).toBeVisible();
```

Call `page.route()` or `context.route()` only when a test needs it. One route sends each request of the page through Node and turns off the browser cache.

## Combine steps of one journey

Each UI test loads the editor again. Put checks that use the same start state in one test, and use `test.step()` for each check. Keep the tests separate when one check can hide a failure of the next check.

## Set a feature override

Use `TestRequirements` to put experiment overrides in test storage:

```typescript
const requirements: TestRequirements = {
	storage: { N8N_EXPERIMENT_OVERRIDES: JSON.stringify({ 'my_experiment': true }) },
};
test.use({ requirements });
```

The `session` fixture enables the default project features for UI and API-only tests. Use `n8n.start.withProjectFeatures()` to re-apply them after a test changes them. See the [test requirements type](../Types.ts) for other overrides.

## Verify an existing journey after a refactor

Read the old test name and its assertion. Keep an assertion that proves the same behavior. Run the changed spec, then run `pnpm --filter n8n-playwright janitor` to check test architecture. See the [test migration guide](https://www.notion.so/n8n/Best-Practices-Test-Migration-Refactoring) for more cases.
