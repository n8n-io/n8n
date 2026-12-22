# @n8n/frontend-module-log-streaming

Frontend feature module. Consumed from source by the editor-ui shell through
`src/app/modules.manifest.ts`; there is no build step and no `dist`.

This module holds the log streaming settings page (`/settings/log-streaming`), its paywall and the
modal that creates, edits, tests and deletes event destinations.

Every source code file in this package is under the n8n Enterprise License, because the directory name
`log-streaming.ee` contains `.ee` (see `LICENSE.md` in the repository root).

Read the full guide at `packages/@n8n/module-cli/frontend-module-guide.md`. It gives the
descriptor contract, the registration points and the known problems. This README gives a
summary only.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-log-streaming
pnpm turbo lint --filter=@n8n/frontend-module-log-streaming
pnpm turbo lint:styles --filter=@n8n/frontend-module-log-streaming
pnpm turbo test --filter=@n8n/frontend-module-log-streaming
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
