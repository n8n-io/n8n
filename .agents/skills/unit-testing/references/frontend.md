# Frontend tests (editor-ui and frontend modules)

Most logic is in `useX.ts`, so most tests go there.

## Layers

| Layer | Test it when | How |
|---|---|---|
| `useX.ts` | It has branching, state, async flow or error handling | Call the composable. Check the returned refs and the side effects. Do not mount a component |
| `x.store.ts` | It has actions, derived state or caching | Real store: `setActivePinia(createPinia())`. Mock the API file |
| `X.vue` | It has behavior that the user sees: render conditions, events | `createComponentRenderer`. Find elements by role or text |
| `x.api.ts` | It maps or validates data. This is rare | Mock `makeRestApiRequest` |

## Mocking

1. Real: utils, composables, Pinia stores.
2. Mock the API file: `vi.mock('@/features/x/x.api')`. This is the default seam
   for data.
3. Mock a store with `createTestingPinia` and `mockedStore` only when the real
   store needs heavy setup. Then assert what the user sees and the store
   actions that the unit calls.

Do not stub a child component to avoid setup. Stub one only when it needs a
browser API.

## Helpers

| Helper | editor-ui | Module |
|---|---|---|
| `createComponentRenderer`, `renderComponent` | `@/__tests__/render` | `@n8n/frontend-test-utils` |
| `mockedStore`, `waitAllPromises`, `useEmitters` | `@/__tests__/utils` | `@n8n/frontend-test-utils` |
| `createTestNode`, `createTestWorkflow`, `mockNodeTypeDescription` | `@/__tests__/mocks` | none |

- Globals (`describe`, `it`, `expect`, `vi`) are on. `restoreMocks: true`
  restores `vi.spyOn` spies only. It does not clear the calls of `vi.fn()`
  mocks. If a test asserts on calls of a shared `vi.fn()`, call
  `vi.clearAllMocks()` in `beforeEach`. Reset fake timers yourself.
- Use `userEvent`, not `fireEvent`. Use `data-test-id` only when no role or
  text query works.
- `createTestingPinia()` stubs actions. Pass `{ stubActions: false }` for real
  actions.
- A composable that uses `onMounted` or `inject` needs a small host component.
  Example: `editor-ui/src/app/views/useSourceControlPullReload.test.ts`.
- A composable that subscribes on mount needs a test that unmount stops it.
- An event bus does not await its handlers. Call `await flushPromises()` after
  `bus.emit(...)`.

## Example

```ts
// Shape only: `useCredentialDelete` is an example name.
import { createPinia, setActivePinia } from 'pinia';
import * as credentialsApi from '@/features/credentials/credentials.api';
import { useCredentialDelete } from './useCredentialDelete';

vi.mock('@/features/credentials/credentials.api');

describe('useCredentialDelete', () => {
	beforeEach(() => setActivePinia(createPinia()));

	it('clears the busy state when the delete fails', async () => {
		vi.mocked(credentialsApi.deleteCredential).mockRejectedValue(new Error('boom'));
		const { isDeleting, deleteCredential } = useCredentialDelete();

		await deleteCredential('1');

		expect(isDeleting.value).toBe(false);
	});
});
```

## Run

```bash
pnpm agent:test --filter n8n-editor-ui -- <path/to/file.test.ts> --maxWorkers=1
```

In a module, use its package name, for example
`--filter @n8n/frontend-module-insights`.
