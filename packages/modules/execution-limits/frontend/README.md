# @n8n/frontend-module-execution-limits

Frontend feature module. Consumed from source by the editor-ui shell through
`src/app/modules.manifest.ts`; there is no build step and no `dist`.

Read the full guide at `packages/@n8n/module-cli/frontend-module-guide.md`. It gives the
descriptor contract, the registration points and the known problems. This README gives a
summary only.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-execution-limits
pnpm turbo lint --filter=@n8n/frontend-module-execution-limits
pnpm turbo lint:styles --filter=@n8n/frontend-module-execution-limits
pnpm turbo test --filter=@n8n/frontend-module-execution-limits
```

Go through turbo, not `pnpm --filter <pkg> typecheck`: this package is consumed
from source, and on a cold tree its platform dependencies have not been built
yet. Turbo builds them first; the bare pnpm form does not.

## Import rules

Import only the n8n platform packages that the guide lists. Never import another module or the shell.
Rules and reasons: [Imports and boundaries](../../../@n8n/module-cli/frontend-module-guide.md#imports-and-boundaries).

## Project policies flag

The project policies UI stays hidden by default.
Set `N8N_ENV_FEAT_EXECUTION_LIMITS_PROJECT_POLICIES=true` to show it.
Only the value `true` shows it.
Each entry point of the project policies UI must check `canReadProjectPolicies`
from `useExecutionLimitsAccess`. A project policies route must check it in a
route guard, so that a direct link cannot open the route.
This flag does not affect the instance policy, the backend module or the API.
Remove the flag when the project policies UI is ready for release (GOV-645).

## Adding UI

This package does not call the shared preset yet: its `vite.config.ts` lists the same three plugins.
For plugins, icons, styles and route components, read [Adding UI](../../../@n8n/module-cli/frontend-module-guide.md#adding-ui).
