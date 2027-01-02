# Frontend module

A frontend module is one unit of editor-ui function. It is a workspace package at
`packages/modules/<name>/frontend`. A descriptor registers it with the editor-ui shell.

Modules give these benefits:

- **Organization:** Feature code has one home. Its public entry says what the rest of the app
  can use.
- **Independence:** You typecheck, lint and test one feature in seconds. You do not run all of
  editor-ui (~770K lines of `.ts` and `.vue`; `src/features/` holds ~600K of that).
- **Decoupling:** A module cannot read the shell or another module. Features stay separate.
- **Ownership:** One package has one `OWNERS` line.
- **Parity:** The frontend module id is the same as the backend module id. Both read
  `/rest/module-settings`.

Frontend modules are **source-only**. They declare `"main": "src/index.ts"`. They have no `build`
script and no `dist`.

There are two reasons. First, `tsdown` cannot compile `.vue` SFCs, and `@n8n/stores` and similar
packages build with `tsdown`. Second, a `dist` would have no consumer, because an alias already
points every frontend package at its `src`. The Vite graph of the shell compiles module sources
directly.

"Built separately" here means **typechecked, linted and tested separately**. That is the source of
the CI benefit.

This guide describes the CLI that shipped. If it disagrees with the original modularization
design proposal (CAT-3680), the code is correct. This guide marks each disagreement.

## Quickstart

Run these commands from the monorepo root:

```sh
pnpm n8n-module-sdk create                      # prompts for name and stack
pnpm n8n-module-sdk create my-feature --stack=frontend
```

`create` asks two questions. It asks for the module name. It then asks for the frontend half, the
backend half, or both.

The name is the one spelling of your module. It becomes the package suffix, the directory name,
the file infix and the descriptor `id`. It must also be the same as the backend module id. Write
it in kebab-case, and start every word with a letter. The CLI refuses any other form.

The command prints this output:

```
✔ Created packages/modules/my-feature
  packages/modules/my-feature/frontend  → @n8n/frontend-module-my-feature
  updated @n8n/frontend-vite-config/index.ts (Vite alias)
  updated editor-ui/package.json (dependency)
  updated editor-ui/tsconfig.json (paths)
  updated editor-ui/src/app/modules.manifest.ts (registration)

 ╭───────────────────────────────────────────────────────────────────╮
 │                                                                   │
 │  Next:                                                            │
 │    pnpm install                                                   │
 │    pnpm turbo typecheck --filter=@n8n/frontend-module-my-feature  │
 │    pnpm turbo lint --filter=@n8n/frontend-module-my-feature       │
 │    pnpm turbo test --filter=@n8n/frontend-module-my-feature       │
 │                                                                   │
 │    Frontend: packages/@n8n/module-cli/frontend-module-guide.md    │
 │                                                                   │
 ╰───────────────────────────────────────────────────────────────────╯
```

Biome prints one more line before that output: `Formatted 12 files in 5ms. No fixes applied.` The
CLI formats the new package and every file that it changed. A registration line can be longer than
the limit of 100 columns. Without this step, the next `format:check` in CI fails on a module that
nobody changed by hand.

**Caution:** do not change those next-steps to `pnpm --filter … typecheck`. They use turbo for a
reason.

A module reads `n8n-workflow` and `@n8n/permissions` from their built `dist`, because the module
tsconfig base does not list them in `paths`. A direct `--filter` run on a cold tree then fails
with many errors:

```
../../../@n8n/api-types/src/agent-builder-tool-node-types.ts(5,8): error TS2307: Cannot find module 'n8n-workflow' or its corresponding type declarations.
../../../@n8n/api-types/src/api-keys.ts(1,34): error TS2307: Cannot find module '@n8n/permissions' or its corresponding type declarations.
```

Your module is correct. `turbo typecheck` declares `dependsOn: ["^build"]`. Turbo builds the
dependencies first, and the typecheck then passes. `lint` and `test` pass in both forms.

The CLI makes every edit outside the new package idempotent. You can run the command again after
a partial failure.

### `--stack=backend` creates a separate package

The backend half is a built workspace package at `packages/modules/<name>/backend`. The CLI adds
its runtime dependency and lazy registration to `packages/cli`. It also adds the module id to the
validated list in `@n8n/backend-common`.

Read `docs/backend/how-to/build-a-backend-module.md` before you add backend behavior.

## File structure

```sh
packages/modules/my-feature/frontend/
├── package.json               # source-only; deps are L0-L2 only; exports `.` and the descriptor
├── tsconfig.json              # extends the shared module base; adds the Vize content mapper
├── tsconfig.vite.json         # type-checks vite.config.ts in a program of its own
├── vite.config.ts             # vitest config + the shared source aliases
├── oxlint.config.mts          # lints the TypeScript and the SFC scripts
├── vize-lint.config.mjs       # lints the Vue templates
├── biome.jsonc
├── README.md
└── src/
    ├── index.ts               # the public entry for consumers
    ├── my-feature.module.ts   # the descriptor (entrypoint); the manifest imports it by subpath
    ├── my-feature.store.ts    # Pinia store(s)
    ├── my-feature.store.test.ts
    └── __tests__/
        └── setup.ts           # per-package test bootstrap
```

Add the directories and files that you need: `views/`, `components/`, `composables/`,
`my-feature.api.ts` and `my-feature.constants.ts`.

Do not change the config files and the `package.json` `scripts` that the scaffolder writes.
`packages/@n8n/module-cli/src/conformance.test.mjs` compares them with the templates for each
module. If your module must differ, add an entry with a reason to `EXCEPTIONS` in that test.

Only `.module.ts` must have an infix, the same as on the backend. Use an infix on the other files
also. A module with many files is then easy to search.

The example in the repository is **`packages/modules/instance-registry/frontend`**. It is the
first extraction, and still the only one. It is small enough to read at one time.

## Entrypoint

The entrypoint has two files. `src/index.ts` holds what the shell can import.
`src/<name>.module.ts` holds the descriptor.

```ts
// src/index.ts — the module's public entry for consumers.
export { MyFeatureModule } from './my-feature.module';
export { useMyFeatureStore } from './my-feature.store';
```

`package.json` exports the two files:

```json
"exports": {
  ".": "./src/index.ts",
  "./my-feature.module": "./src/my-feature.module.ts"
}
```

`modules.manifest.ts` imports the descriptor from the `./<name>.module` subpath, not from
`src/index.ts`. The manifest is in the static import graph of `main.ts`, so all that it imports
goes into the boot chunk. The subpath keeps the barrel and all that the barrel exports out of
that chunk. `editor-ui/src/app/modules.manifest.test.ts` fails when a manifest import uses the
barrel.

Any other deep path into `src/` is not part of the contract. If the shell or another package needs
a value, export that value from `src/index.ts`.

```ts
// src/my-feature.module.ts
import { defineFrontendModule } from '@n8n/frontend-module-sdk';

export const MyFeatureModule = defineFrontendModule({
	// Must match the backend module id: both gate off `/rest/module-settings`.
	id: 'my-feature',
	name: 'My Feature',
	description: 'What this module does',
	icon: 'box',
});
```

Declare every descriptor with `defineFrontendModule()`. It is the canonical form.
It returns the object that you give it, and it changes no behaviour. It gives you
two things:

- One seam. The SDK gets one function to attach validation or a dev-mode check
  to. Ten annotated object literals give it none.
- Inference. Each field keeps its literal type, so `MyFeatureModule.id` reads as
  `'my-feature'` and not as `string`.

Do not annotate the descriptor also. `defineFrontendModule()` checks the object
against `FrontendModuleDescription`, and the annotation makes the types wide
again.

The `id` field is critical. `settingsStore.isModuleActive(id)` reads the `activeModules` list from
the backend. An id with no backend twin is never active. A route that uses the module availability
guard then does not resolve.

A descriptor with no surfaces is correct. `instance-registry` is such a module. Its store is the
full module. The descriptor makes it a module that the shell knows, and not a library that the
shell imports.

## The descriptor contract

`FrontendModuleDescription` (`@n8n/frontend-module-sdk/src/types/descriptor.ts`) declares the
extension surfaces. The shell connects them at three different levels. Read the difference before
you use a surface.

### Live — the shell registers these, and a reader shows them

| Field                   | Register function                   | Reader                                   |
| ----------------------- | ----------------------------------- | ---------------------------------------- |
| `routes`                | `registerModuleRoutes`              | vue-router                               |
| `projectTabs`           | `registerModuleProjectTabs`         | `ProjectHeader`                          |
| `resources`             | `registerModuleResources`           | `ResourcesListLayout`                    |
| `modals`                | `registerModuleModals`              | `DynamicModalLoader`                     |
| `adHocModalKeyPrefixes` | `registerModuleModals`              | `modalRegistry` (keys minted at runtime) |
| `settingsPages`         | `registerModuleSettingsPages`       | `SettingsSidebar`                        |
| `pushHandlers`          | `registerModulePushHandlers`        | `useModulePushDispatcher`, in `App.vue`  |
| `parameterInputs`       | `registerModuleParameterInputs`     | `ParameterInput`, `ParameterInputFull`   |
| `runDataDisplayModes`   | `registerModuleRunDataDisplayModes` | `RunData` and its display mode select    |

### Position of a settings link

The settings sidebar lists its links under headings: Personal, People & access, AI, Integrations,
Security, Operations and Billing.

Each item in `settingsPages` accepts an optional `section` (`'personal' | 'people' | 'ai' |
'integrations' | 'security' | 'operations' | 'billing'`) and an optional integer `order`. The
sidebar groups the shell links and the module links by `section`, then sorts each group from low to
high `order`. The shell links use 10, 20, 30, and so on inside each section. Pick a number between
two shell links of your section to put your link between them. A link without `order` goes last in
its section. Two links with the same `order` keep their registration order. A link without
`section` is listed before the first heading. Neither field is part of `IMenuItem`.

All the register functions are in `editor-ui/src/app/moduleInitializer/moduleInitializer.ts`.
`main.ts` registers `routes` before the mount. `app/init/index.ts` registers
`runDataDisplayModes` before the login check, so a visitor in preview mode sees run data. It
registers the other surfaces after the login.

`pushHandlers` has one more rule. Only an **active** module registers its handlers. A module
handler also stops the built-in handler of the shell for that push type. A handler from an
inactive module would stop the built-in handler and give no message.

### The shell registers this one, but nothing shows it

`registerModuleCommands` puts `commands` into `commandRegistry`. No command-bar host reads that
registry. `features/shared/commandBar` still makes its list from its own `use*Commands`
composables. The registry keeps your `commands` array, but the command bar never shows it.

### Types-only — these do nothing at all

`locales` · `shortcuts` · `banners` · `setup`

The SDK exports the types. No file in the shell reads them. A value that you set does nothing: no
error, no warning, no behaviour.

Do not use `commands` or the four types-only fields yet. **CAT-3685** tracks the remaining work.
The descriptor that the CLI writes repeats this split in a comment, so you see it as you write.

**Note:** this is the most common cause of lost time for a new module author. The type accepts
your `commands` array, and no component draws it.

### Run data display modes

A display mode is a view of run data in the NDV input and output panes and in the Logs panel, next
to Table, JSON and Schema. A module adds one with `runDataDisplayModes`:

```ts
runDataDisplayModes: [
	{
		id: 'chart',
		label: () => i18n.baseText('chart.displayMode'),
		icon: 'chart-column-decreasing',
		component: async () => await import('./ChartView.vue'),
		canRender: ({ data, pane }) => pane === 'output' && data.length > 0,
	},
],
```

- `id` must be lowercase kebab-case, such as `chart` or `geo-map`. It is also the saved display
  mode and the telemetry `view` value. Do not change it after a release. The ids in
  `BUILT_IN_DISPLAY_MODES` are reserved.
- `canRender` decides if the select offers the mode. It gets all items of the selected run, not
  filtered by search. It must be synchronous and cheap, because it runs on every data change. When
  it returns false for the saved mode, the pane shows its default view and keeps the saved mode.
- `autoSelect: true` makes the output pane select the mode when the node opens or finishes a run,
  if `canRender` is true. When the node opens, it wins over the automatic switch to Binary or
  Rendered (AI).
- `supports.search: true` shows the search field. Without it, the search field is hidden and
  `search` is always `''`.

The component gets `RunDataDisplayModeProps`: `data`, `node`, `pane`, `runIndex`, `outputIndex`,
`search` and `compact`. `data` is never paginated, so a component that can get many items must
handle that itself. The shell's too-much-data check measures only the current page. Pinned data needs no code: `data` holds the pinned items when the node has them.

### Route names are yours, and a check guards them

A route name is global to the router. `router.addRoute` replaces a duplicate name and gives no
warning. The route that loses then does not resolve.

The central `VIEWS` enum of the shell made every name unique. A module cannot import `VIEWS`,
because `VIEWS` is in `@/app/constants` — the shell. Declare your own constant, and export it from
your `constants.ts` file:

```ts
// src/my-feature.constants.ts
export const MY_FEATURE_VIEW = 'my-feature';
```

`assertUniqueRouteNames` (`@n8n/frontend-module-sdk`) gives that check back. `registerModuleRoutes`
calls it before it adds a module route. It throws an error if a name is the same as a shell name
or as another module name:

```
Duplicate route name "my-feature" declared by module "my-feature" — already taken by the app shell.
```

`features/workflow-reviews/module.descriptor.ts` is the example in the shell of module-owned name
constants.

### Route gating

`registerModuleRoutes` writes `meta.moduleName = <module id>` on every route of a module. The
availability check is **per route, and optional**. It runs only if the route asks for it:

```ts
routes: [
	{
		path: '/my-feature',
		name: MY_FEATURE_VIEW,
		component: MyFeatureView,
		meta: {
			middleware: ['authenticated', 'rbac', 'custom'], // 'custom' → checkModuleAvailability
			middlewareOptions: { rbac: { scope: 'myFeature:manage' } },
		},
	},
],
```

If `meta.middleware` has no `'custom'` entry, the route resolves. The state of the module then
makes no difference.

### Routes that read a feature flag

A `beforeEnter` guard that reads a PostHog flag can run before the flags arrive. When the login
response has no flags, the PostHog SDK sends them later, and until then each flag reads as off.
Set `meta.waitForFeatureFlags: true` on the route. The global guard of the shell then waits for
pending flags, at most 3 seconds, before `beforeEnter` runs.

Do not wait in `beforeEnter` itself. Vue Router does not cancel the redirect of a guard when a
newer navigation starts during the wait, so a late redirect can replace the page that the person
opened since. After the global guard, Vue Router cancels the old navigation as it should.

### Placeholder page for licensed features

An unlicensed module is inactive, so its settings links and routes disappear. To show a paywall
instead, set `placeholderPage` with the module's license feature:

```ts
placeholderPage: {
	licenseFlag: 'logStreaming', // a key of `settings.enterprise`
	component: async () => await import('./views/MyFeaturePaywall.vue'),
},
```

When the module is inactive and `licenseFlag` is off, its settings links stay and its routes show
this page. The `available` getter and route `rbac` still apply. The shell adds the `'custom'` guard
to these routes, so you don't need to list it. Route views must be lazy loaders. The shell picks
the view or the placeholder once, on the first load of the route.

If the module is licensed but inactive, for example turned off with `N8N_DISABLED_MODULES`, it
stays hidden. A module that is unlicensed and also turned off still shows the page, because the
frontend can't tell it apart from a module that is only unlicensed.

## Import-light descriptors

The descriptor file must not load a component, a store or an API client of its own module with a
static import, directly or through another file. It must not call a store or `i18n` at module
scope: put the call in a getter, a guard or a handler. It can import the SDK, types, its own
constants and permission checks, and packages that the shell loads at boot.

```ts
const MyFeatureView = async () => await import('./views/MyFeatureView.vue');
```

There are two reasons. The first reason applies today.

1. **Boot order.** The imports of `main.ts` reach `modules.manifest.ts`, so JavaScript runs every
   descriptor body *before* `app.use(pinia)`. A `useXStore()` call at module scope then runs with
   no active Pinia.
2. **Chunks, later.** Import-light descriptors are the condition for one `import()` chunk for each
   module. A descriptor that imports its own views puts the full module in the entry bundle, even
   when the module is inactive.

**The shell descriptors are not all correct yet.** Five descriptors are still in the shell, and
all of them load their view components lazily. But four of them call `i18n` at module scope:
`core/dataTable` calls `useI18n()`, and `agents`, `ai/chatHub` and `ai/instanceAi` call
`i18n.baseText()` in a `settingsPages` literal. Correct the descriptor that you extract: put each
call in a getter, as `otel.module.ts` does. Copy a descriptor from a module package, not from the
shell.

## Imports and boundaries

A module can depend on **L0–L2 packages only**. The shared tsconfig base resolves this set from
source:

`@n8n/api-types` · `@n8n/chat` · `@n8n/chat-hub` · `@n8n/composables` · `@n8n/constants` ·
`@n8n/design-system` · `@n8n/frontend-constants` · `@n8n/frontend-module-sdk` ·
`@n8n/frontend-utils` · `@n8n/i18n` · `@n8n/rest-api-client` · `@n8n/stores` · `@n8n/telemetry` ·
`@n8n/utils`

A module also uses `@n8n/permissions`, `n8n-workflow`, `vue`, `vue-router` and `pinia`. These five
resolve from their built `dist`. That is why the next-steps commands use turbo.

Never import another `@n8n/frontend-module-*`. Never import `@/…`, because `@/…` is the shell.

### Caution: several platform packages are subpath-only

**Caution:** import the subpath, and not the package root. A root import fails in two different
ways:

```ts
import { useSettingsStore } from '@n8n/stores';       // ❌ TS2305: no exported member
import { useToast } from '@n8n/composables';          // ❌ TS2307: cannot find module

import { useSettingsStore } from '@n8n/stores/settings.store';   // ✅
import { useToast } from '@n8n/composables/useToast';            // ✅
```

`@n8n/stores/src/index.ts` has one line: `export * from './constants'`. A root import of it
resolves, but it gives you nothing that you need.

`@n8n/composables` has no `src/index.ts` file. Its `exports` map declares only `"./*"`. A root
import of it does not resolve.

`@n8n/frontend-constants`, `@n8n/frontend-utils` and `@n8n/utils` behave in the same way. The alias
table marks them `entry: false`. A package with no root entry gets no bare-specifier alias, on
purpose (`@n8n/frontend-vite-config/index.ts`).

Always import the subpath. The dependency list in the design proposal shows root imports. That
list is wrong.

### The no-cross-module rule: what a tool stops, and what it does not

Four mechanisms protect this boundary. Two stop an accidental import, and two stop a deliberate one.

**Two mechanisms stop an accidental cross-module import.**

The `vite.config.ts` file of a module spreads `frontendAliases`. That set holds the platform table
and the `@n8n/tournament` rewrite. A second array, `modulePackages`, holds the sibling modules.
Only the shell expands that array, through `frontendModuleAliases`. An import of a sibling then
does not resolve in a test run:

```
Error: Failed to resolve import "@n8n/frontend-module-instance-registry" from "src/cross.test.ts". Does the file exist?
  Plugin: vite:import-analysis
```

The typecheck also fails, because the shared tsconfig base has no module `paths`.

**Neither of these two stops a deliberate cross-module import.** Add the sibling to your
`dependencies`, and pnpm makes a symlink to it. Modules are source-only
(`"main": "src/index.ts"`), so node resolution finds the sibling and uses no alias. The tsconfig
base says the same:

> `paths` lists the L0-L2 packages a module consumes from source. Module packages are absent
> from it on purpose, which stops an *accidental* cross-module import — but it is not a
> boundary: `paths` is additive, so once a module declares another module as a dependency,
> pnpm symlinks it and the import typechecks clean. Two checks enforce the boundary: the
> `@n8n/oxlint-config/frontend-module` layer (imports) and the code-health rule
> `frontend-module-boundary` (`package.json`).
>
> — `packages/@n8n/typescript-config/tsconfig.frontend-module.json`

**Two checks stop a deliberate import. Both fail CI.**

- **Lint.** The Oxlint layer `@n8n/oxlint-config/frontend-module` rejects an import of
  `@n8n/frontend-module-*` or `@/…`, including a type-only import. `@n8n/frontend-module-sdk` is
  allowed.
- **Manifest.** The code-health rule `frontend-module-boundary` rejects `@n8n/frontend-module-*`
  and `n8n-editor-ui` in each dependency section of the `package.json` of a module. It also
  rejects an alias of one of them, such as `"roles-ui": "workspace:@n8n/frontend-module-roles@*"`.
  The SDK is allowed. A lint disable comment cannot silence this check.

Both messages tell you the fix. Move the shared code to an L0 to L2 package, such as `@n8n/stores`
or `@n8n/composables`, or use a contribution surface or a capability of the SDK.

The lint rule does not see two forms. Other checks stop them:

- An inline type, such as `import('@n8n/frontend-module-mcp').T`. The typecheck fails until the
  module declares the dependency, and then the manifest check fails.
- A relative path into another package. `pnpm boundaries:check` fails.

No lint or boundary check reports a style block that loads a style of the shell, such as
`@use '@/app/css/variables'`.
Reviewers, look for this form.

**`pnpm boundaries:check` alone does not hold the boundary.** It runs `turbo boundaries` against a
baseline in the repository (`.boundaries-baseline.json`). The count of issues can only decrease.
`turbo boundaries` reports an *undeclared* dependency or a reach-in import. It accepts a declared
dependency by design.

## Stores

A Pinia store registers itself on the first `use…Store()` call. You declare nothing in the
descriptor, and you connect no lifecycle.

```ts
import { defineStore } from 'pinia';
import { ref } from 'vue';

export const useMyFeatureStore = defineStore('myFeature', () => {
	const isReady = ref(false);
	const markReady = () => { isReady.value = true; };
	return { isReady, markReady };
});
```

Export the store from `src/index.ts` if a file outside the module reads it. `instance-registry`
does this, because `AboutModal` and `useDebugInfo` read its cluster-info store.

## Capabilities

A capability is a shell action that a module calls but cannot import. The shell provides an
implementation at boot. The module reads it through a typed token.

Declare one only when all three rows hold. If one row fails, use the surface named in it.

| Check | Otherwise |
|---|---|
| The module needs a runtime action or a reactive read, not a component | Use `componentRegistry` |
| The target is shell-core state with no path down to an L2 package | Import the L2 package |
| No contribution surface fits (components, modals, commands, resources, push handlers, parameter inputs) | Use the contribution surface that fits |

Four files hold one capability:

```ts
// packages/frontend/@n8n/frontend-module-sdk/src/capabilities/myThing.ts
export const myThing = declareCapability<(id: string) => void>('my-thing');

// packages/frontend/@n8n/frontend-module-sdk/src/capabilities/index.ts
export { myThing } from './myThing';

// packages/frontend/editor-ui/src/app/capabilities.manifest.ts
capabilityRegistry.provide(capabilities.myThing, (id) => useMyShellStore().touch(id));

// your module, in a handler or a route guard
capabilityRegistry.use(capabilities.myThing)(id);
```

Give the type parameter of `declareCapability` explicitly. It is the contract both sides get
checked against.

**Caution:** `use()` throws when the capability has no provider and no `fallback`. That is
intended: a missing provider is a bootstrap bug, and a silent no-op hides it. Never call `use()`
at module scope, because the shell provides after your module file is evaluated. Use `tryUse()`
for a presence check; it returns `undefined` and ignores the `fallback`.

In a module test there is no shell, so provide a stub in `beforeEach` and call
`capabilityRegistry.clear()` in `afterEach`.

The shell's full list is `editor-ui/src/app/capabilities.manifest.ts`. The other registries are
contribution surfaces and not capabilities. They stay as they are.

## Module settings and the timing problem

There are two levels of gating. They come from **different endpoints at different times**:

```ts
// Level 1 — is the module enabled on this instance at all?
settingsStore.isModuleActive('my-feature')          // from `settings.activeModules`

// Level 2 — module-specific configuration
settingsStore.moduleSettings['my-feature']?.enabled // from `/rest/module-settings`
```

**Caution:** do not read `moduleSettings` before the login. It is `{}` until then.

`getModuleSettings()` runs one time, in the login hook in `editor-ui/src/app/init/index.ts`. The
object is empty during the boot and during the route registration. An early read returns
`undefined`, and your code then behaves as if the module is inactive.

Never read it at module scope. Never read it in the setup body of a store. Never read it on the
path before the login. Read it in a route guard, a computed value or an event handler. This is the
full pattern:

```ts
const isEnabled = computed(
	() => settingsStore.isModuleActive('my-feature') &&
	      settingsStore.moduleSettings['my-feature']?.enabled === true,
);
```

`isModuleActive` is safe earlier, because it reads the main settings payload and not
`/rest/module-settings`. But it is also empty before `getSettings()`.

## Register the module with the shell

A module does nothing until the shell can see it. The shell needs **four file edits and one
`OWNERS` line**. The CLI makes the four edits. Read this section when you register a module by
hand, or when you debug a CI failure.

| # | Where                                          | What                                      | Scaffolded? |
| - | ---------------------------------------------- | ----------------------------------------- | ----------- |
| 1 | `@n8n/frontend-vite-config/index.ts`           | an entry in the `modulePackages` array     | ✅          |
| 2 | `editor-ui/package.json`                       | `"@n8n/frontend-module-x": "workspace:*"`  | ✅          |
| 3 | `editor-ui/tsconfig.json`                      | two `paths` entries (bare + `/*`)          | ✅          |
| 4 | `editor-ui/src/app/modules.manifest.ts`        | import (from the `/<name>.module` subpath) + array entry | ✅ |
| 5 | `OWNERS`                                       | one line for the new package               | ❌ do this  |

Add the ownership line when you create the module. A package with no owner is the start of an
incomplete migration.

**Put #1, #2 and #3 in the same PR.** They are not alternatives. Each one serves a different
resolver:

- **#1** is the Vite alias. It makes the dev server and the production bundle read your module
  from `src`. A person maintains this table by hand. It does not appear without that edit.
- **#2** makes a bare import resolve outside Vite, for the type check and for node.
- **#3** makes the type check resolve the same `src` that Vite resolves.

**Note:** the list came from the file system in the past. It does not now. Commit `fae4c98` made
that change on purpose, and gave a table that you read and edit. If you read an older description
of this system, this is the part that changed.

### A test guards the table by name

If you forget #1, you do not get a silent split between the bundle and the typecheck. You get a
test failure with the name of the package. Remove a module from the table, then run
`editor-ui/vite/aliases.test.ts`:

```
 FAIL  vite/aliases.test.ts > editor-ui vite aliases > aliases every source package editor-ui typechecks from src
AssertionError: expected [ '@n8n/frontend-module-my-feature' ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "@n8n/frontend-module-my-feature",
+ ]
```

The message gives the name of the package that you forgot. That test enforces the registration. It
is a real gate, and not a convention. The failure is also real: for months, `vue-tsc` read four
packages from `src` while the build used their `dist`.

**Note:** the test makes sure that the alias table, the `paths` of editor-ui and the shared module
base agree. It says nothing about an import of one module by another module. That is the separate
boundary above, and no tool enforces it.

The old `pnpm check:frontend-aliases` script is gone. `aliases.test.ts` replaced it. The guard now
runs in the standard frontend test job, and not in `lint:ci`.

If you add a **platform** package, or you rename one, add it to the `sourcePackages` array in the
same file. Then update `editor-ui/tsconfig.json` and `tsconfig.frontend-module.json` to agree. The
same test reports a file that you forgot.

A person maintains `packages/@n8n/typescript-config/tsconfig.frontend-module.json` by hand. It must
agree with the alias table and with the `paths` of editor-ui. `aliases.test.ts` fails if they
disagree.

## Typecheck

The `typecheck` script of each module runs two programs:

1. `tsrs --fast --runExternalCode --noEmit -p tsconfig.json` checks `src` with `tsconfig.json`,
   which extends `@n8n/typescript-config/tsconfig.frontend-module.json`. `tsrs` is a port of the
   TypeScript 7 compiler. The `contentMappers` entry of `tsconfig.json` gives the `.vue` files to
   Vize, which maps them to TypeScript. `--runExternalCode` lets `tsrs` load Vize.
2. `tsrs --fast --noEmit -p tsconfig.vite.json` checks `vite.config.ts`. `tsconfig.vite.json` extends
   `@n8n/typescript-config/tsconfig.frontend-module-vite.json`, which extends the first base.

The type check reads some workspace packages, such as `n8n-workflow`, from their `dist`. If a
dependency is not built, it reports `TS2307: Cannot find module '<package>'` in many files. Run
`pnpm turbo typecheck --filter=@n8n/frontend-module-<name>`. Turbo builds the dependencies first.

Learn these facts about the two base files first.

### A module inherits the base, and adds only `contentMappers`

A relative path in the base resolves against the directory of the base file. `paths`, `files` and
the design-system entry of `rootDirs` use such paths. For this reason one shared base can serve a
module at any depth.

`${configDir}` is the exception. TypeScript replaces it with the directory of the config file that
consumes the base, also when the base declares it. The base uses it in `include` and in the first
`rootDirs` entry. `tsconfig.frontend-module-vite.json` uses it in its `include` entry,
`${configDir}/vite.config.ts`. So the `tsconfig.vite.json` of each module only extends that base.

The `tsconfig.json` of a module also declares the content mapper:

```jsonc
{
	"extends": "@n8n/typescript-config/tsconfig.frontend-module.json",
	"contentMappers": [{ "package": "vize", "extensions": [".vue"] }]
}
```

`tsrs` resolves the mapper package from the directory of the config file that declares it. The base
cannot declare it, because `@n8n/typescript-config` does not depend on `vize`. If `vize` does not
resolve, `tsrs` reports `TS18075`.

### The base adds the ambient `.d.ts` shims

```jsonc
"files": [
	"../../frontend/@n8n/design-system/src/shims-modules.d.ts",  // ~icons/*, markdown-it-task-lists
	"../../frontend/@n8n/stores/src/shims.d.ts"                  // window.BASE_PATH
]
```

Your module never imports these ambient declarations, so no import adds them to the program. The
base adds them because your module reads `@n8n/design-system` and `@n8n/stores` **from source**.
A built `dist` carries its own declarations. Source does not, so the consumer must add them.

### The base sets `types`

The base sets `types` to `vite/client`, `vitest/globals`, `unplugin-icons/types/vue`,
`@testing-library/jest-dom/vitest` and `vite-svg-loader`. TypeScript resolves each entry from the
directory of your module. So your module must declare `vite`, `vitest`, `unplugin-icons`,
`@testing-library/jest-dom` and `vite-svg-loader` as dependencies. The template does this.

`vite-svg-loader` gives the declarations of `.svg?component` imports. Without `vite.config.ts` in
the program, no other file adds them.

Do not set `compilerOptions.types` in your module. Your list replaces the list of the base. It does
not add to it.

### `vite.config.ts` has a program of its own

The types of `vite.config.ts` load `@vitest/browser`. Its `toHaveTextContent` conflicts with the
one from `@testing-library/jest-dom` that your tests use. The type checker keeps the declaration
that it reads first, so the result depends on the order in which it reads the files. So
`tsconfig.json` does not include `vite.config.ts`. `tsconfig.vite.json` checks it instead, and the
`typecheck` script runs both. Do not add `vite.config.ts` to the `include` of `tsconfig.json`.

`tsconfig.frontend-module-vite.json` empties `rootDirs`, `types` and `files`. So this program does
not get the `@testing-library/jest-dom` types of the main program.

### `useUnknownInCatchVariables: false`

Every module inherits this flag from the base file. A `catch` variable then has the type **`any`,
and not `unknown`**. This code compiles in a module. It does not compile in another package:

```ts
try { … } catch (error) {
	error.anything;  // no TS18046. `error` is `any`.
}
```

This flag is not a style decision. It is the cost of a read of `@n8n/rest-api-client` from source.
That package sets the flag in its own tsconfig, and its `catch` blocks need it. The flag must then
hold for every consumer. editor-ui has the same line. The flag goes away when the source of that
package no longer needs it.

Narrow the type of each error by hand.

## Lint

```sh
pnpm turbo lint --filter=@n8n/frontend-module-my-feature      # oxlint, then vize lint
pnpm --filter @n8n/frontend-module-my-feature lint:fix        # oxlint --fix, then vize lint
```

A module does not use ESLint. Two tools lint it:

- **Oxlint** lints the TypeScript files and the `<script>` blocks of the SFCs.
  `oxlint.config.mts` extends `@n8n/oxlint-config/frontend-module`. That layer adds the import
  boundary to `@n8n/oxlint-config/frontend`. Its type-aware rules run on `.ts` files only, not on
  SFC scripts.
- **Vize** (`vize lint`) lints the Vue templates and the SFC structure. `vize-lint.config.mjs`
  exports the shared config from `@n8n/oxlint-config/vize`. Do not rename this file to
  `vize.config.*`: Vize does not read that name as a `-c` file.

`lint:fix` does not pass `--fix` to `vize lint`, because nobody has tested the Vize fixes yet.
Correct the Vue template findings by hand.

The `eslint-disable` comments for `vue/*` rules work unchanged: Vize reads them.

## Adding UI

`vite.config.ts` calls the shared preset, `frontendModuleViteConfig()` from
`@n8n/frontend-vite-config/module`. Only vitest reads this file, because the shell bundles a module
from source. The preset holds three plugins. Thus a `.vue` file that renders a design-system
component compiles in a test with no more setup:

- `@vitejs/plugin-vue` compiles single-file components.
- `unplugin-icons` gives the `~icons/lucide/*` virtual modules that `N8nIcon` uses.
- `vite-svg-loader` gives the `custom/*.svg` icon components of design-system. Without this plugin,
  an `.svg` import is a data-URI string. Vue then renders that string as a tag name, and jsdom
  rejects it.

Change these plugins in the preset, not in the `vite.config.ts` of one module.

The CLI writes `src/__tests__/design-system-icons.test.ts`. This test renders one icon of each kind.
If the preset loses a plugin, the test suite of the module fails. Keep this test while the module
renders a design-system component.

Put styles in a scoped `<style lang="scss">` block, and use the tokens of design-system.
`stylelint.config.mjs` exports `frontendConfig` from `@n8n/stylelint-config/frontend`. editor-ui
uses the same config.

```sh
pnpm turbo lint:styles --filter=@n8n/frontend-module-my-feature   # .scss, .sass and .vue files
```

Load each route component lazily. "Import-light descriptors" gives the reasons.

## Tests

```sh
pnpm turbo test --filter=@n8n/frontend-module-my-feature   # vitest run
pnpm --filter @n8n/frontend-module-my-feature test:dev     # watch
```

Put each test next to its code (`my-feature.store.test.ts`). editor-ui uses the same convention.

The preset in `vite.config.ts` holds the Vue and icon plugins and the shared source aliases. A
`.vue` file then compiles in a test with no more setup. "Adding UI" tells you more.

`src/__tests__/setup.ts` imports the shared jsdom harness, `@n8n/vitest-config/setup/frontend`.
That harness gives the observers, `matchMedia`, canvas, timers and the teardown guards. The file
then starts Pinia for each test.

Each package starts the frameworks itself, on purpose. `@n8n/i18n` has `@n8n/vitest-config` in its
`devDependencies`. A start of i18n inside the shared harness would make a turbo cycle. Add the
`useI18n` start to your own setup file if your module needs it.

### Two entries in `package.json` are mandatory

**`"test:changed": "janitor test-scoped"`.** The CI for a PR runs `pnpm test:ci:frontend:changed`.
That script is
`turbo run test:changed --continue --filter='./packages/frontend/**' --filter='./packages/modules/**'`.

Turbo **does nothing for a package that has no such script**. It gives no error and no skip
message. Your tests then never run in the CI for a PR, and the job passes.

The second `--filter` puts modules in the frontend test job. `packages/modules/**` is not inside
`packages/frontend/**`. Without that filter, a module leaves the sharded frontend job and joins the
backend job.

Four packages have this defect today: `@n8n/frontend-module-sdk`, `@n8n/frontend-constants`,
`@n8n/frontend-utils` and `@n8n/eslint-plugin-design-system`. Do not add a fifth.

**`passWithNoTests: true`.** Your module inherits this option from `@n8n/vitest-config/frontend`.
That is the config factory, and not the `setup/frontend` harness above. Do not override the option.

CI splits the frontend into two shards (`--shard=N/2`). vitest exits with an error when a shard
gets no test file. A module with few tests would then fail on shard 2 for no reason.

The two options are a compromise. `passWithNoTests` makes an empty module suite pass. So
`test:changed` and one real test are your true protection. The CLI writes an example test that
passes. Replace that test. Do not delete it.

## Publish the package

The repository publishes frontend module packages. Do not add `"private": true`. This decision
reverses the design proposal, on purpose (Alex, 2026-08-05).

`scripts/check-workspace-private-deps.mjs` fails `pnpm lint:ci` if a public package has a private
workspace **runtime** dependency. The repository publishes `n8n-editor-ui`, and that package
depends on every module at run time.

**Caution:** do not mark a module private. `npm install n8n` then fails, because the install graph
points at packages that nobody published.

Keep `"license": "LicenseRef-n8n-sustainable-use"`. Do not add `private`.

### Enterprise (`.ee`) modules

`LICENSE.md` puts a file under the n8n Enterprise License when its directory name contains `.ee`
or its file name contains `.ee.`. Put an enterprise module in `packages/modules/<id>.ee/`, so that
every file of the module has the marker.

The CLI refuses `.ee` in a module name. Do these steps instead:

1. Scaffold the module with its id: `pnpm n8n-module-sdk create <id> --stack=frontend`.
2. Move the directory: `git mv packages/modules/<id> packages/modules/<id>.ee`.
3. In `@n8n/frontend-vite-config/index.ts`, change the `dir` of the module to
   `modules/<id>.ee/frontend`.
4. In `editor-ui/tsconfig.json`, change the two `paths` entries of the module to
   `../../modules/<id>.ee/frontend/src/...`.
5. Run `pnpm install`, and commit the `pnpm-lock.yaml` change. The lockfile keys each package by
   its path.

Keep the package name, the descriptor `id` and the `license` field. Only the directory name
changes. Because the directory name and the module id are now different, the CLI does not find
the module again: `pnpm n8n-module-sdk create <id> --stack=backend` writes
`packages/modules/<id>/backend`. Put a backend half under `packages/modules/<id>.ee/` by hand.
`packages/modules/log-streaming.ee` is an example of a `.ee` module directory. It has only a
frontend half.

## Future work

1. **Five descriptor surfaces do not work yet.** `commands` goes into `commandRegistry`, but no
   command-bar host reads that registry. `locales`, `shortcuts`, `banners` and `setup` are types,
   and no file reads them (**CAT-3685**). Until that work lands, cross-feature code stays in the
   shell.
2. **Per-module i18n.** A module keeps its strings in the central `en.json` of `@n8n/i18n` today.
   The target is the `locales` descriptor field with per-module key types. The central `en.json` is
   the accepted alternative, but it must not become permanent.
3. **One build-time chunk for each module.** After the descriptors are import-light, the manifest
   can become a static map of dynamic imports. Vite then emits one chunk for each module. The
   decision point is the end of wave 2, with bundle data. The team decided against a module load
   at run time.
4. **Updating `OWNERS` is a manual step.** An addition to the CLI is a small and clear follow-up.
5. **`@n8n/module-cli` has no `lint` script.** Type-aware lint on a package with no types gives
   only `no-unsafe-*` noise. Ten other `@n8n/*` packages ship in the same way, and Biome still
   formats this one. Review this decision if the CLI grows past a few hundred lines.

## FAQs

- **Which module is a good example?** `packages/modules/instance-registry/frontend`. It is the
  first extraction, and it is small enough to read fully.
- **Why is there no `build` script?** There is nothing to build. The Vite context that loads a
  module reads it from source. That context is the dev server, the production build of the shell,
  or the vitest run of the module. See the introduction.
- **Does `pnpm dev` still hot-reload?** Yes, with no change. There is one Vite dev server. A change
  to a file in a module hot-reloads in the same way as a change to a file in
  `editor-ui/src/features/`.
- **My module needs a value from another module. What must I do?** Do not import that module. Move
  the shared value into an L2 package, such as `@n8n/stores` or `@n8n/composables`. If you cannot
  move it, the two features are one module. If you need a contribution point that does not exist,
  ask for it on the SDK. The registries are the supported method, and a direct import is not.
- **Do I need a backend module also?** Only if your feature needs a gate on the backend. If a
  backend twin exists, the two ids **must** be the same, because `isModuleActive` and
  `/rest/module-settings` use the same string. See
  `docs/backend/how-to/build-a-backend-module.md`.
- **Must every new feature be a module?** Yes, after the wave-1 pilots prove the pattern. Each new
  feature then starts as a package. The editor core — canvas, NDV and the node creator — stays in
  the shell for now. See the modularization roadmap on CAT-3680.
  The code-health rule `editor-feature-folders` fails a PR that adds a feature folder that is not in
  `editor-ui/src/features/feature-folders.txt`.
- **Does a module PR need a special PR-title scope?** No. A module PR keeps the `editor` scope.
- **How do I remove a module?** Do these five steps:
  1. Find the files that import the module.
  2. Reverse the four registrations.
  3. Delete the package.
  4. Run `pnpm install`.
  5. Run `editor-ui/vite/aliases.test.ts` again.
