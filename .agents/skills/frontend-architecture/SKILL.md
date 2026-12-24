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

Build from parts that have one role each:

| Part | Role | File |
|---|---|---|
| Render | Markup, styles, local UI state, UI timing (focus, `nextTick`) | `X.vue` |
| Entity | One logical thing: its state, what is derived from it, the actions that change it | `useX.ts` |
| Rules | Pure logic with no Vue: filter, sort, validate, convert | `x.utils.ts` |
| Shared state | State that unrelated views use | `x.store.ts` |
| Requests | Calls to the backend | `x.api.ts` |

These rules are for the code that you add. They never tell you to refactor
code that the task does not touch. For a local fix, keep the current
structure.

Other documents own these topics. Do not repeat them:
[packages/frontend/AGENTS.md](../../../packages/frontend/AGENTS.md) (imports,
UI text, legacy components), `packages/@n8n/module-cli/frontend-module-guide.md`
(modules), `n8n:unit-testing` (tests), `n8n:ui-review` (styles),
`n8n:content-design` (UI text).

## 1. Does the change add a feature to a large file?

A file is **large** when one of these is true. The numbers are signals, not
exact limits:

- A `.vue` file has a `<script>` of about 250 lines or more, a `<template>`
  of about 150 lines or more, 10 or more props, or 6 or more stores.
- A composable or utils file has about 300 lines or more.
- A store holds more than one domain.

API files, type files and constants have no size signal.

| Your change | Do |
|---|---|
| It changes code that is already there: a fix, a condition, a label, one more value in an existing request. Or it adds a function to an existing API file, or an action to the store of its domain | Edit in place. Keep the diff small. Do not extract or move other code. |
| It adds something that a user can see or do to a large file: a new request, filter, notice, section, row, field, setting, tab, step or mode | Put it in new files (sections 2 to 4). In the large file, add only the wiring: an import, one call, one tag. Aim for about 25 added lines or fewer. End your answer with "Proposed split:". |

One more setting row in a large form is a new child component that gets its
part of the draft with `v-model`. When a file that is not large would become
large because of your change, use the second row too.

If the new code needs state that is buried in the large file, pass it as an
argument, a prop or a `v-model`. If that needs a move of more than a few
lines of old code, stop and ask the user. When nobody can answer (a bot, a
CI agent), add the code in place, but still put requests and watchers in a
composable, and name the blocking state in "Proposed split:".

"Proposed split:" is the last paragraph of your answer. Name the large file,
its shape ([references/shapes.md](references/shapes.md)), and two to four
parts of its old content that you would move out, with the file for each.
Say that you did not do this and that the user decides. Do not write it for
an edit in place.

## 2. Entities, rules and render

An **entity** is one source of truth, with all that is derived from it and
each action that changes it. A list that the user filters, sorts and saves is
one entity: `useItems` returns `items`, `filters`, `visibleItems`, `save`,
`isLoading` and `error`.

- Do not split an entity by verb (`useItemsFilter`, `useItemsSort`). A second
  entity starts at a second source of truth with its own lifetime: the draft
  of a modal (`useItemForm`), a notice with its own timers.
- Name an entity after the thing (`useItems`), not after a component
  (`useItemsView`) or a role (`useItemsLogic`). A composable that holds all
  the logic of one component is the same large file with a different name.
- Rules that need no Vue go in `x.utils.ts`. The composable calls them.
- Derive, do not copy: a filtered list is a `computed`, not a ref that a
  `watch` fills.
- Create an entity one time, in the component that owns it, and give it to
  the children (section 4). A second call of a stateful composable makes a
  second, separate state.
- Split the render by what the user sees: filters, table, editor.
- Do not create a composable that only passes values through.
- Each composable cleans up what it starts
  ([references/state.md](references/state.md)).
- For the place of a new file, read
  [references/placement.md](references/placement.md).

## 3. What a `.vue` file can do

| In the `.vue` file | In a composable |
|---|---|
| Props, emits, slots, `v-model` | Every request, also a store action that loads data |
| Local UI state: `isOpen`, `hovered` | A flow of more than one awaited step |
| UI timing: `nextTick`, focus, `router.push`, a confirm dialog | A `watch` on store data or remote data |
| A `computed` that formats data for display | Rules: they go in utils, and the composable calls them |
| A store read, or one store action in a user event handler | Loading data in `onMounted` or on a filter change |

A `.vue` file does not send requests. It never imports a function from an
`*.api.ts` file or from `@n8n/rest-api-client`, and never calls
`makeRestApiRequest`. Type imports and `ResponseError` checks are allowed.

A component that calls a store action that can fail handles the failure
([references/errors.md](references/errors.md)).

When your change adds a request, a `watch` on remote data, or a second
handler that does more than call one action, put the new logic in a
composable. Leave the old logic where it is, unless the user asks.

Do not add a mode prop or a boolean prop that switches large blocks with
`v-if`: write one component for each variant. Do not relay props through a
component that does not use them: use the child's own composable or
`provide`/`inject`.

## 4. State and remote data

Use the first place that works:

1. In the component, or in the composable of the entity.
2. Props and `v-model` from the owner to its children.
3. Typed `provide`/`inject`, when the components between would only relay.
4. A Pinia store, only when unrelated views use the state or it must stay
   after a route change. A draft of a modal or a page does not go in a store.

An entity composable that loads data returns the data, its own `isLoading`
and its own error, drops a late response when the input changed, and stops
when its owner unmounts. Details:
[references/state.md](references/state.md),
[references/data.md](references/data.md),
[references/types.md](references/types.md).

## Before you finish

- [ ] A fix stayed in place. A new feature in a large file is in new files,
      and the large file got wiring only, or you used the fallback.
- [ ] No old code was refactored without a request. When you added a feature
      to a large file, the last paragraph starts with "Proposed split:".
- [ ] Each new composable is one entity, named after the thing.
- [ ] Rules without Vue are in `*.utils.ts`. Derived lists are `computed`.
- [ ] No `.vue` file sends a request. A failing action has a handler.
- [ ] New state sits at the first place from section 4 that works.
