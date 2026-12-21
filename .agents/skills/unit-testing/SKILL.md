---
name: n8n:unit-testing
description: >-
  Use before fixing any bug and before you add or change logic, even when the
  request does not mention tests. A bug fix starts with a test that fails
  first. A feature or a behavior change in a composable, store, component,
  service, controller or node needs the same check. Also use when adding tests
  to existing code or reviewing tests that assert on mocks or restate the
  implementation. Decides whether the change needs a Vitest unit test and how
  to write one that can fail for a real reason. Not for a rename, a copy
  change, or a styling change. To reproduce a bug from a Linear ticket without
  a fix, use n8n:reproduce-bug.
---

# Unit testing

Write a test only when you can name a bug that the test would catch. "The
mock was not called" is not a bug. "A cancelled order still gets charged" is a
bug. If you cannot name such a bug, do not write the test.

Terms:

- **Unit:** the code under test.
- **Entry point:** the public part of the unit, the one that other code calls:
  an exported function, a composable, a store action, a service method, a
  component, a node `execute`.
- **Effect:** a result that a caller of the entry point can observe: a return
  value, a thrown error, rendered text, store state, an emitted event, or a
  call that leaves the unit (an API request, telemetry, a call to another
  service).

Before you write a test, read the reference for the code under test:

- A component, composable, store or frontend API file:
  [references/frontend.md](references/frontend.md)
- A service, controller, repository or node:
  [references/backend.md](references/backend.md)
- Before you add a mock: [references/mocking.md](references/mocking.md)

## What to test

Test:

- Branching, parsing, transformation, validation.
- State changes: stores, retries, caches.
- An entry point that other code calls.
- Every bug fix.

Skip:

- Wiring and passthrough: a controller that only calls a service, a re-export.
- Types, constants, i18n text.
- A component that only renders its props. A prop that is bound directly to a
  class or a text, such as `$style[theme]`, is rendering. A computed value with
  a condition is logic: test it.
- Behavior that needs a real browser, a real database or a real network
  connection. Use an integration test or Playwright.

When you skip a test, say so in your answer and give the reason.

## Plan the tests

1. List what the unit does: each condition, each state change, each request,
   each message to the user, each event or call that leaves the unit.
2. Give each item an assertion that fails when the item breaks.
3. Group the assertions by action, not by item. One test runs one action from
   start to end and asserts all of its effects: the state while the request is
   open, the state after it, the payload that is sent, the message that the
   user sees.
4. For a condition, test both outcomes.
5. Use `it.each` when one action runs over many inputs.

## Before you add a test

1. Find the test file of the unit. Its name ends in `.test.ts` or `.spec.ts`.
   It is next to the source file or in a `__tests__` folder. If it exists, add
   your test to it. Do not make a second test file for the same unit.
2. Read the tests in that file. If a test already covers the behavior that you
   change, change that test. Do not add a second test for the same behavior.
3. When you change code, test only the behavior that your diff changes. Do
   not add tests for code that the diff does not touch.
4. Each test must catch a bug that no other test catches. If two tests fail
   for the same bug, keep one.

## Bad tests in the block that you change

Fix the bad tests (see "Anti-patterns") in the `describe` block that holds
your test. If you add a new `describe` block, the block that holds it counts
too.

- Replace `toBeDefined` with a check of the value.
- Give a mock-only test an assertion on an effect. If the action has no
  effect, delete the test.

Do not change bad tests outside those `describe` blocks. List them in your
answer and in the PR description, with the file and the test name.

## A good test

- It calls the entry point and asserts effects.
- Its name states the behavior: `'rejects a workflow with a cycle'`, not
  `'calls validate()'`.
- It compares with a literal. It does not compute the expected value.
- It still passes after a refactor that keeps the behavior.

## Anti-patterns

- **Mock-only:** the test asserts only that a stub was called, or that a stub
  returns what the test set up. A call that leaves the unit is an effect, so
  you can assert it. Use literal arguments, and put the assertion in the same
  test as the other effects of the action.
- **Tautological:** the expected value uses the same logic as the code
  (`expect(add(a, b)).toBe(a + b)`).
- **Framework test:** the assertion passes for almost any implementation,
  because it checks Vue or Vitest and not your code: `toBeDefined`, "returns a
  ref", a large snapshot.
- **Implementation-coupled:** the test calls a private method, mocks a helper
  that is part of the unit, or needs a test-only flag in production code.
- **Long setup:** the setup is longer than the test. The test is at the wrong
  level. Test a larger unit with real parts, or split the code.

## Mocks

Use the first option that works:

1. Real code: pure functions, small classes, Pinia stores.
2. An in-memory fake with the same interface.
3. A mock (`mock<T>()`, `vi.mock`), only for a collaborator that is slow, has
   side effects, or needs the network or a database.

Always mock the network, the clock and randomness.

## Keep tests deterministic

- Await asynchronous actions and assertions. For a pending request, control when
  the promise resolves. For a timer, use a fake clock and restore it after the test.
  Do not sleep, add retries or increase a timeout to make a test pass.
- Use stable fixture values. Give items distinct IDs and labels if a test selects
  one of them. Set dates and sort keys explicitly when order matters.
- Mock external requests. Use an integration test for a real server, socket or
  database. Use a browser test for layout, not a theme build inside a unit test.
- When a test flakes, check the shared setup and other uses of the fixture first.
  Fix the cause where it starts. Verify that the original failure no longer occurs.

## Bug fix

1. Write down the entry point and the bug: "Entry point: `useAgentPublish`.
   Bug: publish shows no error when the request fails."
2. If no entry point reaches the logic, extract the logic first. Do not change
   behavior in that step.
3. Write one test at the entry point. Run it before you change the code. It
   must fail, and the failure must show the bug from the report, not an
   import error or a typo.
4. Make the smallest fix. Run the test again. It must pass.
5. If no unit test can show the bug, do not write one. Name the level that
   covers it (integration, Playwright) in the PR.

For a feature, use the same loop: one failing test, the minimum code, repeat.
Do not write a batch of tests before the code.

## Prove that the test can fail

When you write a test after the code, break the line that it guards. Run the
test and see it fail. Restore the line. If the test stays green, fix it or
delete it.

Do not run mutation testing (`pnpm mutate`, `pnpm mutate:diff`) unless the
developer asks for it.

Propose a mutation run in your answer when the change has risky logic:

- It parses or validates input that comes from outside the unit.
- It decides access, permissions or limits.
- It changes or deletes stored data.

Give the command for the changed lines and their test file. Both paths are
relative to the repository root:
`pnpm mutate packages/cli/src/foo.ts:10-40 --test-files packages/cli/src/__tests__/foo.test.ts`

Do not wait for a reply. If the developer asks for the run, run it one time.
For each surviving mutant that changes behavior, add an assertion that
catches it. List the other survivors in your answer, each with the reason it
does not change behavior. The gate then fails; this is expected. Do not add
`Stryker disable` comments and do not run it again. See
[scripts/mutation-health/README.md](../../../scripts/mutation-health/README.md).

## Run

```bash
pnpm agent:test --filter <package> -- <file> --maxWorkers=1
```

`<file>` is relative to the package folder, not to the repository root:

```bash
pnpm agent:test --filter n8n -- src/services/__tests__/active-workflows.service.test.ts --maxWorkers=1
pnpm agent:test --filter n8n-editor-ui -- src/app/composables/useBackendStatus.spec.ts --maxWorkers=1
```

Do not use watch mode. For the other checks, follow the root
[AGENTS.md](../../../AGENTS.md).

## Before you finish

- Each new test catches a bug that you can name.
- A bug-fix test failed before the fix.
- Each assertion checks an effect, not only a mock call.
- Expected values are literals.
- You fixed the bad tests in the block that you changed. Your answer or PR
  description lists the bad tests that you did not change.
- You ran the focused command in "Run". If you could not run a check, your
  answer says so. Do not report a check that did not run.
- If the change has risky logic, your answer proposes the mutation command.
