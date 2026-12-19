# @n8n/frontend-module-promotions

Frontend feature module. Consumed from source by the editor-ui shell through
`src/app/modules.manifest.ts`; there is no build step and no `dist`.

Read the full guide at `packages/@n8n/module-cli/frontend-module-guide.md`. It gives the
descriptor contract, the registration points and the known problems. This README gives a
summary only.

## Two entry points

- `@n8n/frontend-module-promotions`: constants, the event bus and lazy component
  loaders, for shell files.
- `@n8n/frontend-module-promotions/promotions.module`: the descriptor, for
  `modules.manifest.ts` only.

The descriptor reads `RouterView` and other values when it loads. Keep it out of
the main entry. Then a shell file that imports a constant does not load the
routes, and shell tests that mock `vue-router` do not fail.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-promotions
pnpm turbo lint --filter=@n8n/frontend-module-promotions
pnpm turbo lint:styles --filter=@n8n/frontend-module-promotions
pnpm turbo test --filter=@n8n/frontend-module-promotions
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
