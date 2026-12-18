# Types

Read this when you write the parameters or the return value of a composable,
a store action or an API function.

These rules are for new code. Do not change the types of old code that the
task does not touch.

Give each object shape a name. Do not write an object type in place.

```ts
// Bad: a type in place
export function useSourceControlPullReload({ fitView }: { fitView: () => void }) {}

// Good: a named type, derived from its source
export type SourceControlPullReloadOptions = Pick<
	ReturnType<typeof useCanvasOperations>,
	'initializeWorkspace' | 'fitView'
>;
export function useSourceControlPullReload({ fitView }: SourceControlPullReloadOptions) {}
```

- This is for parameters, options objects, return shapes and `ref<...>()`
  generics of exported code.
- The type literals of `defineProps`, `defineEmits` and `defineModel` can stay
  in place. For `defineEmits`, the lint config bans the call-signature form:
  use `{ event: [args] }`.
- Prefer `type` in new code. Do not convert an old `interface`.
- Look for an existing type first: the `*.types.ts` of the feature,
  `@n8n/api-types`, or the parameter type of the function that you call.
- Derive a type from its source, so that it cannot drift:
  `Pick<ReturnType<typeof useX>, ...>`, `Parameters<typeof fn>[0]`,
  `Awaited<ReturnType<...>>`.
- Name a type after its role: `<Thing>Options`, `<Thing>Result`,
  `<Thing>State`. Export it when a caller or a test needs it.
- A small literal union can stay in place as the type of one field of a named
  type.
- Types that the backend also uses go in `@n8n/api-types`.
