# State

Read this when you add state that more than one component uses.

## Five kinds of state

| Kind | Example | Where it lives |
|---|---|---|
| Component | `isOpen`, a hovered row | A `ref` in the component |
| Scoped | The draft of a modal, the filters of a page | The composable of the owner. Children get it by props or `inject` |
| Server | A list from the backend, options of a select | An entity composable ([data.md](data.md)). A store only when unrelated views use it |
| Form | Field values, dirty flag, validation | The composable of the form: `useXForm` |
| URL | Page, sort, the open tab | The route. Read and write it in a composable, not in a store |

Do not copy server data or URL state into a second ref. Derive from the
source with `computed`.

## Order

Use the first place that works, in the order of SKILL.md section 4.

### Props and `v-model`

The owner creates the state one time and gives each child its part. This
example shows the target design, not the current `WorkflowSettings.vue`:

```vue
<script setup lang="ts">
const { draft, readOnly, save } = useWorkflowSettingsForm();
</script>

<template>
	<TimeoutSection v-model="draft.executionTimeout" :disabled="readOnly" />
</template>
```

A test of `TimeoutSection` then needs no store and no provider. In the child,
use `defineModel()` for its `v-model`.

### `provide`/`inject`

Use it when the components between the owner and the user would only relay
props. Type the key, and give the users actions, not writable state.
`Readonly<Ref<T>>` only stops a new `.value`. To stop writes inside the
object, provide `readonly(draft)`:

```ts
// workflowSettingsForm.context.ts
export type WorkflowSettingsFormContext = {
	draft: DeepReadonly<Ref<WorkflowSettingsDraft>>; // readonly(draft)
	readOnly: Readonly<Ref<boolean>>;
	updateSetting: <K extends keyof WorkflowSettingsDraft>(key: K, value: WorkflowSettingsDraft[K]) => void;
};

export const WorkflowSettingsFormKey: InjectionKey<WorkflowSettingsFormContext> =
	Symbol('WorkflowSettingsForm');

export function injectWorkflowSettingsForm(): WorkflowSettingsFormContext {
	const context = inject(WorkflowSettingsFormKey);
	if (!context) throw new Error('WorkflowSettingsForm is not provided');
	return context;
}
```

A stateful composable creates new state on each call. If two components must
see the same state, call it one time in the owner and pass or provide the
result. Do not call it in each component.

### Pinia store

Use a store only when:

- unrelated views use the state, or
- the state must stay after a route change.

A store is one instance for each store id. A draft in a store stays when the
modal closes, and shows again for a different workflow.

Some stores have one instance for each workflow or each node view, and the
owner provides them. Get them with their inject helper, such as
`injectWorkflowDocumentStore()` or `injectNDVStore()`. Do not create a second
instance. These helpers return a `ShallowRef` of the store: read it with
`.value`. `injectNDVStore()` throws outside the workflow editor. A shared
component uses `injectNDVStoreIfProvided()`.

Store rules:

- One store holds one domain.
- A store shows no toast, opens no modal and does not call the router. The
  composable that calls the action does that.
- When you destructure a store, use `storeToRefs(store)` for its state and
  getters. A plain destructure loses reactivity. Take actions from the store
  directly.

## Composable mechanics

- Call composables at the top of `setup` or of another composable, before
  the first `await`. In an async function, `inject`, lifecycle hooks and
  `useRoute` do not work after an `await`. (A top-level `await` in
  `<script setup>` is the one exception.)
- Take a reactive input as `MaybeRefOrGetter<T>` and read it with `toValue`.
  A plain value does not update.
- Clean up what you start: timers, event bus listeners, subscriptions and
  late responses. Use `onScopeDispose`, or the `onCleanup` argument of
  `watch`.
- Return `readonly()` refs when only the actions of the composable can
  change the state.
- Keep DOM work (focus, scroll, measure) in the component that owns the
  element.
