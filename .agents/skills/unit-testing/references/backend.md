# Backend tests (cli, core, workflow, nodes)

## Where tests go

| Code | Unit test file | Not a unit test |
|---|---|---|
| `packages/cli/src/**` | `__tests__/<name>.test.ts` next to the source | `test/integration/**` and `*.integration.test.ts` use a database. They run with `--script test:integration` |
| `packages/nodes-base/nodes/<Node>/` | `test/` or `__tests__/` in the node folder | A `*.workflow.test.ts` file runs a JSON workflow with `NodeTestHarness` |

## Layers

| Layer | Test it when | How |
|---|---|---|
| Service | It has branching, state, retries or error handling | `new Service(...)` with the dependencies as arguments. Check return values, thrown errors and calls that leave the service |
| Pure helper | It parses, maps or validates | Call it. Do not mock |
| Controller | It has logic of its own. This is rare | Call the method with a `mock<Request>()`. A controller that only calls a service needs no unit test |
| Repository | It has query logic | Use an integration test with a database. Do not mock the query builder |
| Node `execute` | It has branching, mapping or error handling | Mock `IExecuteFunctions`. Mock HTTP with `nock` |

## Mocking

1. Real: pure helpers, small classes, config objects.
2. `mock<T>()` from `vitest-mock-extended` for a dependency that needs a
   database, the network or another module. Pass it to the constructor.
3. `mockInstance(SomeService)` from `@n8n/backend-test-utils` only when the
   code gets the dependency from the DI container and not from the
   constructor.

- Give a mock only the values that the test needs:
  `mock<WorkflowsConfig>({ callerPolicyDefaultOption: 'any' })`.
- Do not replace a typed mock with `as unknown as T`.
- Mock external HTTP services with `nock`.
- When a mock changes the result of `existsSync()` or of another filesystem
  check, read the branch that it activates. Mock each write in that branch,
  unless the test checks the write.
- Set `N8N_USER_FOLDER` to a folder that the test owns before you import n8n
  settings code.

## Example

```ts
// Shape only: `InviteService` is an example name.
import type { UserRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { InviteService } from '../invite.service';

describe('InviteService', () => {
	const userRepository = mock<UserRepository>();
	const service = new InviteService(userRepository);

	it('rejects an invite for an email that already has an account', async () => {
		userRepository.findOneBy.mockResolvedValue(mock({ email: 'a@example.com' }));

		await expect(service.invite('a@example.com')).rejects.toThrow(
			'A user with this email already exists',
		);
	});
});
```

## Run

Use the command in "Run" of `SKILL.md`. Package names: `n8n` (`packages/cli`),
`n8n-core`, `n8n-workflow`, `n8n-nodes-base`.
