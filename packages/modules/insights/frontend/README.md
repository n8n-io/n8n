# @n8n/frontend-module-insights

Frontend feature module. Consumed from source by the editor-ui shell; there is no
build step and no `dist`.

## Two entry points, on purpose

- `@n8n/frontend-module-insights` — `useInsightsStore` and `InsightsSummary`, for
  the shell views that show the summary widget. Every one of them reaches it
  through a lazy `import()`.
- `@n8n/frontend-module-insights/insights.module` — the descriptor, for
  `src/app/modules.manifest.ts`.

The split is measured, not stylistic. The manifest is imported eagerly at boot,
and `InsightsSummary` is an SFC. With both behind one entry, the SFC becomes
statically reachable from the boot chunk: `pnpm build` put `InsightsSummary`'s JS
**and a render-blocking stylesheet** into `dist/index.html` (353 `modulepreload`
entries against 346, and 99 stylesheet links against 98). Keep component code out
of the descriptor's entry.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-insights
pnpm turbo lint --filter=@n8n/frontend-module-insights
pnpm turbo test --filter=@n8n/frontend-module-insights
```

Go through turbo, not `pnpm --filter <pkg> typecheck`: this package is consumed
from source, and on a cold tree its platform dependencies have not been built
yet. Turbo builds them first; the bare pnpm form does not.

## Import rules

Import only the n8n platform packages that the guide lists. Never import another module or the shell.
Rules and reasons: [Imports and boundaries](../../../@n8n/module-cli/frontend-module-guide.md#imports-and-boundaries).

## Adding UI

`vite.config.ts` calls the shared preset, so do not add plugins here. For plugins, icons, styles
and route components, read [Adding UI](../../../@n8n/module-cli/frontend-module-guide.md#adding-ui).

## Test harness

`src/__tests__/render.ts` is this package's own renderer (i18n, pinia,
design-system, a telemetry stub). It is deliberately not the shell's
`@/__tests__/render`, which also provides the workflow document store and the
touch-events directive — editor-core concerns no insights component reads. The
shared harness (`@n8n/vitest-config/setup/frontend`) cannot host a Vue renderer:
it must not import vue, pinia or i18n, or the turbo graph gains a cycle.

Store-level fixtures that several packages need live next to the store instead:
`@n8n/stores/__tests__/defaultSettings` and `@n8n/stores/__tests__/mockedStore`.
