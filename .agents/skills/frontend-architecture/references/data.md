# Remote data

Read this when a component needs data from the backend.

## Layers

```txt
X.vue -> useX.ts   -> x.store.ts -> x.api.ts -> @n8n/rest-api-client
              \------------------> x.api.ts    (the data is not shared)
```

| File | Does | Must not |
|---|---|---|
| `x.api.ts` | Plain `async (context: IRestApiContext, …)` functions. Types from `@n8n/api-types` | Import Vue or Pinia. Keep state |
| `x.store.ts` | Holds data that unrelated views share | Show a toast, open a modal, call the router |
| `useX.ts` | Calls the API function or the store action. Owns `isLoading`, error and side effects | Be imported by a store or an API file |
| `X.vue` | Shows the data, `isLoading` and the error | Import a function from an API file |

In editor-ui and in modules, only an `*.api.ts` file calls
`makeRestApiRequest`. In the `@n8n/rest-api-client` package, obey its
`src/api/<name>.ts` naming.

## The shape of a fetch composable

Each composable that reads remote data returns the same things. A component
does not know how the data was loaded, so a query library can replace the
inside later and no component changes.

```ts
// useSkillDetail.ts
import { onScopeDispose, readonly, ref, shallowReadonly, shallowRef, toValue, watch } from 'vue';
import type { MaybeRefOrGetter, Ref } from 'vue';
import type { SkillDetail } from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getSkill } from './skills.api';

export type SkillDetailResult = {
	data: Readonly<Ref<SkillDetail | null>>;
	isLoading: Readonly<Ref<boolean>>;
	error: Readonly<Ref<Error | null>>;
	reload: () => Promise<void>;
};

export function useSkillDetail(skillId: MaybeRefOrGetter<string | undefined>): SkillDetailResult {
	const rootStore = useRootStore();
	const latest = useLatestFetch();
	const data = shallowRef<SkillDetail | null>(null);
	const isLoading = ref(false);
	const error = ref<Error | null>(null);

	async function reload() {
		const id = toValue(skillId);
		if (data.value?.id !== id) data.value = null; // do not show the old skill
		error.value = null;
		if (!id) {
			latest.invalidate(); // a response for the old id must not come back
			isLoading.value = false;
			return;
		}
		const isLatest = latest.next();
		// A response can arrive after the input changed and before the watcher runs
		const isCurrent = () => isLatest() && toValue(skillId) === id;
		isLoading.value = true;
		try {
			const skill = await getSkill(rootStore.restApiContext, id);
			if (isCurrent()) data.value = skill;
		} catch (cause) {
			if (isCurrent()) error.value = cause instanceof Error ? cause : new Error(String(cause));
		} finally {
			if (isCurrent()) isLoading.value = false;
		}
	}

	watch(() => toValue(skillId), reload, { immediate: true });
	onScopeDispose(latest.invalidate);

	return {
		data: shallowReadonly(data), // the DTO is replaced as a whole
		isLoading: readonly(isLoading),
		error: readonly(error),
		reload,
	};
}
```

Rules:

- One composable for each entity. A second resource with its own lifetime is
  a second entity. Do not put two resources behind one `isLoading` flag.
- Drop a late response with `useLatestFetch` from `@n8n/composables`. Call
  `invalidate()` when the input is cleared and when the scope is disposed, not
  only when a new request starts.
- After an `await`, check that the response is current before you write
  shared state, navigate or show a notice. The modal can be closed and the
  workflow can be a different one.
- When the API function takes an `AbortSignal`, abort it in the cleanup of the
  watcher.
- The composable decides what a failure means. An optional list can keep its
  last value. A failed save must reach the user
  ([errors.md](errors.md)).
- Sorting, mapping and filtering of the response are plain functions in
  `*.utils.ts`. The composable calls them.
- Take a reactive input as `MaybeRefOrGetter` and read it with `toValue`.
- Return `readonly()` refs. Use `shallowReadonly()` for a `shallowRef` that
  holds a DTO, because `readonly()` makes each field readonly and the type
  no longer matches the DTO.
- `n8n:unit-testing` decides the tests and how to host the composable. A
  test of a fetch composable can mock the API file. Useful cases: the input
  changes while a request runs, and the input is cleared after a failure.
