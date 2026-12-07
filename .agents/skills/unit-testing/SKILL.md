---
name: n8n:unit-testing
description: >-
  Decides whether a change needs a unit test and how to write one worth keeping
  (Vitest). Use before fixing any bug: a bug fix starts with a test that fails
  first. Also use when adding or changing logic, adding tests to existing code,
  or reviewing tests that assert on mocks or restate the implementation. Not
  for a rename, a copy change, or a styling change. To reproduce a bug from a
  Linear ticket without a fix, use n8n:reproduce-bug.
---

# Unit testing

A test earns its place only if it can fail for a real reason. Before you write
one, name the bug that makes it fail. If you cannot name one, do not write it.
"The mock was not called" is not a bug. "A cancelled order still gets charged"
is a bug.

## What to test

Test:

- Branching, parsing, transformation, validation.
- State changes: stores, retries, caches.
- A contract that other code uses: a composable, a store action, a service
  method, a node `execute`.
- Every bug fix.

Skip:

- Wiring and passthrough: a controller that only calls a service, a re-export.
- Types, constants, i18n text, a component that only renders its props. A
  prop that is bound directly to a class or a text, such as `$style[theme]`,
  is rendering. A computed value with a condition is logic: test it.
- Behavior that needs a browser, a database and the network together. Use an
  integration test or Playwright.

Before you write, list what the unit does: each guard, each state change, each
request, each message, each event or call that leaves the unit. Each item needs
an assertion that fails when the item breaks.

Do not write one test for each item. One test follows one action from start to
end and asserts all of its effects: the state while the request is open, the
state after it, the payload that is sent, the message that the user sees. For a
guard, test both sides. Use `it.each` for one action over many inputs.

## Before you add a test

1. Find the test file of the unit. If it exists, add your test to it. Do not
   make a second test file for the same unit.
2. Read the tests in that file. If a test already covers the behavior that you
   change, change that test. Do not add a second test for the same behavior.
3. When you change code, test only the behavior that your diff changes. Do
   not add tests for code that the diff does not touch.
4. Each test must catch a bug that no other test catches. If two tests fail
   for the same bug, keep one.

## Bad tests next to yours

Fix the bad tests (see "Anti-patterns") in the `describe` block that holds
your test. If you add a new `describe` block, the block that holds it counts
too.

- Replace `toBeDefined` with a check of the value.
- Give a mock-only test an assertion on an effect that a caller can see. If
  there is no such effect, delete the test.

Do not change bad tests outside those `describe` blocks. List them in the PR
description, with the file and the test name.

## A good test

- It calls a public seam and checks what a caller can observe: a return value,
  a thrown error, rendered text, store state, an emitted event.
- Its name states the behavior: `'rejects a workflow with a cycle'`, not
  `'calls validate()'`.
- It compares with a literal. It does not compute the expected value.
- It passes after a refactor that keeps the behavior.

## Anti-patterns

- **Mock-only:** the test asserts only that a stub was called, or that a stub
  returns what the test set up. A call that leaves the unit (a store action,
  telemetry, an event, an API request) is an effect. Assert it with literal
  arguments, in the same test as the other effects of the action.
- **Tautological:** the expected value uses the same logic as the code
  (`expect(add(a, b)).toBe(a + b)`).
- **Framework test:** `toBeDefined`, "returns a ref", a large snapshot.
- **Implementation-coupled:** the test calls a private method, mocks an
  internal collaborator, or needs a test-only flag in production code.
- **Long setup:** the setup is longer than the test. The seam is wrong.

## Mocks

Use the first option that works:

1. Real code: pure functions, small classes, Pinia stores.
2. An in-memory fake with the same interface.
3. A mock (`mock<T>()`, `vi.mock`), only for a collaborator that is slow, has
   side effects, or needs the network or a database.

Always mock the network, the clock and randomness.
Examples: [references/mocking.md](references/mocking.md).

## Bug fix

1. State the seam and the bug in one sentence: "Seam: `useAgentPublish`. Bug:
   publish shows no error when the request fails."
2. If no public seam reaches the logic, extract it first. Do not change
   behavior.
3. Write one test at the seam. Run it. It must fail for the reason in the bug
   report.
4. Make the smallest fix. Run the test again.
5. If no unit seam can show the bug, name the level that covers it
   (integration, Playwright) in the PR.

For a feature, use the same loop: one failing test, the minimum code, repeat.
Do not write a batch of tests before the code.

## Prove that the test can fail

When you write a test after the code, break the line that it guards. Run the
test and see it fail. Restore the line. If the test stays green, fix it or
delete it.

Before you open the PR, run `pnpm mutate:diff`. It mutates only the lines that
your branch changed. It passes only when no mutant survives. For each mutant
that survives, add an assertion that catches it. If the mutant does not change
behavior, mark it with `// Stryker disable next-line <Mutator>: <reason>`. See
[scripts/mutation-health/README.md](../../../scripts/mutation-health/README.md).

## Run

```bash
pnpm agent:test --filter <package> -- <path/to/file.test.ts> --maxWorkers=1
```

Do not use watch mode. For the other checks, follow "Verify changes" in the
root [AGENTS.md](../../../AGENTS.md).

For a component, composable, store or API file, read
[references/frontend.md](references/frontend.md) first.

## Before you finish

- Each new test fails for a bug that you can name.
- A bug-fix test failed before the fix.
- Each assertion checks an effect that a caller can see, not only a mock call.
- Expected values are literals.
- You fixed the bad tests around your test. Your answer or PR description
  lists the bad tests that you did not change.
- You ran the focused command in "Run" and `pnpm mutate:diff`.
