# Candidate deterministic checks

Recurring rules that a script can decide from the code alone. Build them as lint,
code-health or test-file checks instead of prompt rules. Sketches come from the judge
and need a human check.

## Use a Set or pre-built index map for lookups instead of rescanning arrays, re-spreading accumulators or nested loops per item.

- Check: Flag Array.includes calls on an id-list variable inside a .filter/.map/.some callback within workflow-reviews services; suggest a Set.
- Scope: `packages/cli/src/modules/workflow-reviews.ee/**`
- Evidence: (4 PRs: #34040, #36476, #40709, #41335)

## Backend module repository methods must take a required transaction/operation context parameter with no default, following the documented transactional pattern.

- Check: Scan repository class methods in module repositories for a parameter named ctx with a default initializer such as `ctx = {}` and fail on any.
- Scope: `packages/cli/src/modules/promotions.ee/database/repositories/**`
- Evidence: (3 PRs: #36770, #42555, #43362)

## Declare authorization on promotion controller routes themselves, before the service runs, so unauthorized callers cannot reach service logic or learn existence from errors.

- Check: Scan controller route handlers in promotions.ee that use an authenticated request and fail when a handler has neither @GlobalScope nor @ProjectScope.
- Scope: `packages/cli/src/modules/promotions.ee/**controller.ts`
- Evidence: (2 PRs: #38434, #38847)

## Use Object.hasOwn instead of the `in` operator for key checks on untrusted or merged data.

- Check: Scan changed TS files for `in` operator checks against merged data objects (`!(key in obj)`) and flag them in favor of Object.hasOwn.
- Scope: `packages/cli/src/credentials/**`
- Evidence: (2 PRs: #40963, #41832)

## New client API wrapper methods need a request-level test asserting endpoint, encoded path, query or multipart fields and returned response.

- Check: For each public method added to the N8nClient class, fail if no test file under the CLI package calls that method name without mocking it.
- Scope: `packages/@n8n/cli/src/client.ts`
- Evidence: (2 PRs: #39566, #41019)

## Check the workflow-reviews feature availability gate (license and module active) on every service or controller entry point before reading or writing.

- Check: Scan public methods of classes in workflow-reviews.ee services and fail when a method does not call the feature gate's assertAvailable.
- Scope: `packages/cli/src/modules/workflow-reviews.ee/**`
- Evidence: (2 PRs: #44138, #44315)

## Assert exact expected values or full objects instead of loose matchers (expect.any, arrayContaining, non-empty checks, falsy defaults, toMatchObject) when the expected value is known.

- Check: Scan test files for expect.any(Array) inside toMatchObject or toEqual assertions on name lists and flag them.
- Scope: `packages/modules/promotions/frontend/src/**/*.test.ts`
- Evidence: (5 PRs: #41691, #41864, #43401, #44855, …)
