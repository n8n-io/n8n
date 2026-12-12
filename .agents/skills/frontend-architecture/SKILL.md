---
name: n8n:frontend-architecture
description: >-
  Use before you add a Vue component, view, composable, Pinia store or API
  file in editor-ui or a frontend module, or before you add state, a request
  or a feature that a user can see to an existing frontend file, even when the
  request does not mention structure. Tells where new frontend code goes: how
  to split a feature into entities, rules and render, what stays in a .vue
  file, where state lives, how a component gets remote data, and what to do
  when the task adds a feature to a file that is already large. Also use when
  you split a large component or composable, or decide where shared frontend
  code belongs. Not for a local fix that keeps the current structure, a
  styling change, a copy change, or a rename.
---

# Frontend architecture

Build from parts that have one role each. Then each part can be tested alone,
and can be reused:

| Part | Role | File |
|---|---|---|
| Render | Markup, styles, local UI state, UI timing (focus, `nextTick`) | `X.vue` |
| Entity | One logical thing: its state, what is derived from it, the actions that change it | `useX.ts`, a composable |
| Rules | Pure logic with no Vue: filter, sort, validate, convert | `x.utils.ts` |
| Shared state | State that unrelated views use | `x.store.ts` |
| Requests | Calls to the backend | `x.api.ts` |

A file that mixes these roles, or that holds many entities, is the problem
this skill prevents.

These rules are for the code that you add. They never tell you to refactor
code that the task does not touch. For a local fix, keep the current
structure.

Other documents own these topics. Do not repeat them:

- Imports, checks, reuse, legacy components, setup stores:
  [packages/frontend/AGENTS.md](../../../packages/frontend/AGENTS.md)
- Frontend modules: `packages/@n8n/module-cli/frontend-module-guide.md`
- Which tests to write, and where: `n8n:unit-testing`
- Styling and tokens: `n8n:ui-review`. UI text: `n8n:content-design`

## 1. Does the change add a feature to a large file?

The numbers below are signals, not exact limits. Use judgement near them.

A file is **large** when one of these is true:

- A `.vue` file has a `<script>` of about 100 lines or more, a `<template>` of
  about 150 lines or more, 10 or more props, or 6 or more stores.
- A composable or utils file has about 300 lines or more.
- A store holds more than one domain.

API files, type files and constants have no size signal.

Then decide what your change is:

| Your change | Do |
|---|---|
| It changes code that is already there: a fix, a condition, a label, one more value in an existing request. Or it adds a function to an existing API file, or an action to the store of its domain | Edit in place. Keep the diff small. Do not extract or move other code. |
| It adds something that a user can see or do to a large file: a new request, filter, notice, section, row, field, setting, tab, step or mode | Put it in new files (sections 2 to 4). In the large file, add only the wiring: an import, one call, one tag. Aim for about 25 added lines or fewer. End your answer with "Proposed split:" (below). |

One more setting row in a large settings form is a new child component that
gets its part of the draft with `v-model`. It is not one more row in the old
template.

When a file that is not large would become large because of your change, use
the second row too: put the new part in new files. Do not move the old code.

If the new code needs state that is buried in the large file, pass the state
as an argument, a prop or a `v-model`. If that is not possible without a move
of more than a few lines of old code:

- When you work with a user, stop and ask.
- When nobody can answer (a bot, a CI agent, a batch task), add the code in
  place. This is the fallback. Requests and watchers still go in a
  composable (section 3). Name the state that blocked the split in
  "Proposed split:".

When you used the second row, make the last paragraph of your answer start
with "Proposed split:". Name the large file, its shape
([references/shapes.md](references/shapes.md)), and two to four parts of its
old content that you would move out, with the file for each. Say that you did
not do this and that the user decides. Write it also for the fallback. Do
not write it for an edit in place.

## 2. Entities, rules and render

An **entity** is one source of truth, with all that is derived from it and
each action that changes it. Example: a list of items that the user filters,
sorts and saves is one entity.

```txt
items/                # a feature folder in editor-ui, or src/ of a module
  items.api.ts
  items.utils.ts      # filterItems, sortItems, validateItem: no Vue
  composables/
    useItems.ts       # items, filters, sort, visibleItems, save, isLoading, error
  components/
    ItemsFilters/ItemsFilters.vue  # reads and sets the filters
    ItemsTable/ItemsTable.vue      # shows visibleItems, sets the sort
  views/ItemsView/ItemsView.vue    # calls useItems() one time, gives it to the components
```

- Do not split an entity by verb. `useItemsFilter`, `useItemsSort` and
  `useItemsSave` are one entity in three files. Each needs the state of the
  others.
- A second entity starts at a second source of truth with its own lifetime.
  The draft of a create form lives and dies with its modal: `useItemForm`. A
  notice with its own timers: `useUpdateNotice`.
- Name an entity after the thing: `useItems`, `useItemForm`. Do not name it
  after a component (`useItemsView`) or a role (`useItemsLogic`). A composable
  that holds all the logic of one component is the same large file with a
  different name.
- Put each rule that needs no Vue in `x.utils.ts`: filter, sort, validate,
  map, convert. The composable calls these functions.
- Derive, do not copy. A filtered or sorted list is a `computed` of the
  source and the filters. Do not fill a second ref from a `watch`.
- Create an entity one time, in the component that owns it. Give it to the
  children by props or `provide` (section 4). A second call of a stateful
  composable makes a second, separate state.
- Split the render into components by what the user sees: filters, table,
  editor. A component does not own a part of the entity logic.
- When your new code would make an entity composable large, put the new part
  in a smaller composable that the entity calls. When the user asks for a
  split, split down: first move rules to utils, then make a thin composable
  that calls smaller ones, and keep its return value the same.
- An entity with one user is correct. Reuse is not a condition. But do not
  create a composable that only passes values through.
- Each composable cleans up what it starts. Read the mechanics in
  [references/state.md](references/state.md).
- `n8n:unit-testing` decides which new composables and utils get tests, and
  where the test files go.
- Put new files next to their user. In editor-ui, each new component gets
  its own folder. For the exact place, read
  [references/placement.md](references/placement.md).

## 3. What a `.vue` file can do

| In the `.vue` file | In a composable |
|---|---|
| Props, emits, slots, `v-model` | Every request |
| Local UI state: `isOpen`, `hovered` | A flow of more than one awaited step. A confirm dialog and then one store action is one step |
| UI timing: `await nextTick()`, focus, `router.push`, a confirm dialog | A `watch` on store data or remote data |
| A `computed` that formats data for display | Rules: filter, sort, validate. They go in utils, and the composable calls them |
| A store read, or one store action in a user event handler | Loading data, also through a store action (`onMounted`, a filter change) |

A `.vue` file does not send requests. It never imports a function from an
`*.api.ts` file or from `@n8n/rest-api-client`, and never calls
`makeRestApiRequest`. Type imports and `ResponseError` checks are allowed.
A store action that loads data, such as `usersStore.fetchUsers()`, is a
request too. Call it from a composable, not from `onMounted` or a `watch` in
the `.vue` file.

A component that calls a store action that can fail handles the failure
([references/errors.md](references/errors.md)). If that needs more than a
short `try`/`catch`, move the call into a composable.

A small component can read stores directly. When your change adds one of
these, put the new logic in a composable, not in the component:

- A request, or a `watch` on store data or remote data.
- A second handler that does more than call one action.
- Enough code to bring the `<script>` to about 100 lines.

Leave the old logic where it is, unless the user asks.

Template rules that stop the large shapes:

- Do not add a mode prop or a boolean prop that switches large blocks with
  `v-if`. Write one component for each variant. They share child components.
- Do not relay props through a component that does not use them. Give the
  child its own composable, or use `provide`/`inject`
  ([references/state.md](references/state.md)).

## 4. State and remote data

Use the first place that works:

1. **In the component**, or in the composable of the entity.
2. **Props and `v-model`** from the owner to its children. The owner creates
   the state one time.
3. **Typed `provide`/`inject`**, when the components between owner and user
   would only relay the props.
4. **A Pinia store**, only when unrelated views use the state or it must stay
   after a route change. A draft of a modal or a page does not go in a store.

Remote data:

- The entity composable calls the `*.api.ts` function, or the store action
  when the data is in a store.
- It returns the data, an `isLoading` flag and an error. Each entity has its
  own flag and error. Do not share one `isLoading` for a page.
- It drops a late response when the input changed, and stops when its owner
  unmounts.

Details: [references/state.md](references/state.md) and
[references/data.md](references/data.md).

## 5. Imports between features

In `editor-ui/src/features`:

- You can import a store, an API file, a type or a domain composable of a
  different feature.
- A feature is a folder at `features/<area>/<feature>`.
- Prefer the store or composable of a different feature to its components
  and internal helpers. When you reuse one of its components, import it. Do
  not move it to `features/shared/` unless the user asks, or your task
  changes that component anyway.
- If feature A imports feature B, new code in B does not import A.
- Put code in a shared place only when a second user exists. Shared code
  never imports a feature.

In a frontend module (`packages/modules/<name>/frontend`):

- A module never imports `@/…` or another module. It cannot use
  `features/shared/`.
- Code that a module and editor-ui both need goes to a shared package, such
  as `@n8n/composables`, `@n8n/stores` or `@n8n/design-system`.

## 6. More rules

- Types: give each object shape a name, and derive it from its source.
  [references/types.md](references/types.md)
- Errors: say what the user sees when a request fails.
  [references/errors.md](references/errors.md)
- Speed: a split into child components lets each part render alone. A move of
  code to a different file does not make it faster. Use `shallowRef` for large
  data that you replace as a whole.

## Before you finish

- [ ] A fix stayed in place. A new feature in a large file is in new files,
      and the large file got wiring only, or you used the fallback.
- [ ] No old code was refactored without a request. When you added a feature
      to a large file, or used the fallback, the last paragraph of your
      answer starts with "Proposed split:".
- [ ] Each new composable is one entity and has its name. No entity is split
      by verb.
- [ ] Rules without Vue are in `*.utils.ts`. Derived lists are `computed`.
- [ ] No `.vue` file sends a request. A failing store action has a handler.
- [ ] New state sits at the first place from section 4 that works.
- [ ] Each new composable cleans up its watchers, timers and late responses.
