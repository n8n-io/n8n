# @n8n/frontend-module-model-usage

Frontend feature module. Consumed from source by the editor-ui shell through
`src/app/modules.manifest.ts`; there is no build step and no `dist`.

## Page

The **AI usage** settings page, in the AI section. It shows the model calls that the backend
module `model-usage` records, for a range of the last 7, 30, 90 or 365 days:

- The totals: the estimated cost, the calls, the input tokens and the output tokens.
- The estimated cost of each UTC day of the range.
- The five most expensive workflows, agents, users, credentials and models.
- One page of the calls, with the source, the model, the user, the tokens, the duration and the
  cost.

Access:

- The page and its menu entry show only when the module is active and the module settings say
  that calls are recorded (`enabled`).
- The user needs the `modelUsage:read` scope. Only the owner and admins have it.
- The page offers only the ranges within the retention period (`retentionDays`). The server
  refuses longer ranges.

A call links to its source: the workflow, the agent session (else the agent), or the n8n Assistant
session. An Assistant session gets a link only for the user of the call, because only that user
can open it. Other system agents of the Assistant, such as self-healing, show
their name without a link: the Assistant chat does not open their sessions. A production run has
no user, so the User column shows the publisher of its workflow, who pays for it. A call without a price shows the cost "Unknown", and the totals leave it out.

## Development

Read the full guide at `packages/@n8n/module-cli/frontend-module-guide.md`. It gives the
descriptor contract, the registration points and the known problems. This README gives a
summary only.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-model-usage
pnpm turbo lint --filter=@n8n/frontend-module-model-usage
pnpm turbo lint:styles --filter=@n8n/frontend-module-model-usage
pnpm turbo test --filter=@n8n/frontend-module-model-usage
```

Go through turbo, not `pnpm --filter <pkg> typecheck`: this package is consumed
from source, and on a cold tree its platform dependencies have not been built
yet. Turbo builds them first; the bare pnpm form does not.

## Import rules

- Depend on foundation and platform packages only (`@n8n/design-system`,
  `@n8n/stores`, `@n8n/composables`, `@n8n/i18n`, `@n8n/rest-api-client`,
  `@n8n/api-types`, `@n8n/frontend-constants`, `@n8n/frontend-module-sdk`).
  The chart also uses `chart.js` through the design-system charts, and `@vueuse/core`
  to read the color tokens. Never import another
  `@n8n/frontend-module-*`, and never import `@/…` from the shell.
- `@n8n/stores` and `@n8n/composables` are **subpath-only** — import
  `@n8n/stores/settings.store`, not `@n8n/stores`.
- The no-cross-module rule is currently a convention: the shared tsconfig base
  omits sibling modules from `paths`, which blocks an accidental import but not
  a deliberate one (declaring the dependency makes it typecheck clean). No
  rule enforces it yet.

## Adding UI

`vite.config.ts` calls `frontendModuleViteConfig()` from
`@n8n/frontend-vite-config/module`. That shared preset holds the three plugins
a design-system consumer needs, so a `.vue` file compiles in tests with no more
setup:

- `@vitejs/plugin-vue` — single-file components.
- `unplugin-icons` — the `~icons/lucide/*` virtual modules behind `N8nIcon`.
- `vite-svg-loader` — design-system's `custom/*.svg` icon components. Without
  it an `.svg` import is a data-URI string, which Vue renders as a tag name.

Change the plugins in the preset, not in this package.

`src/__tests__/design-system-icons.test.ts` renders one icon of each kind, so a
plugin dropped from the preset fails this package's own suite. Keep that test
while the module renders any design-system component.

SCSS goes in a scoped `<style lang="scss">` block, with tokens from
design-system — `stylelint.config.mjs` holds this package to the same rules the
shell uses. Route components must load lazily — see the note in
`src/model-usage.module.ts`.
