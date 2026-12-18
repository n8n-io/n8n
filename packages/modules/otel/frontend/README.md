# @n8n/frontend-module-otel

Frontend feature module for the OpenTelemetry settings page. Consumed from source
by the editor-ui shell through `src/app/modules.manifest.ts`; there is no build
step and no `dist`.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-otel
pnpm turbo lint --filter=@n8n/frontend-module-otel
pnpm turbo test --filter=@n8n/frontend-module-otel
```

Go through turbo, not `pnpm --filter <pkg> typecheck`: this package is consumed
from source, and on a cold tree its platform dependencies have not been built
yet. Turbo builds them first; the bare pnpm form does not.

## What this module contributes

This is the first extracted module with a UI surface. Its descriptor declares a
lazy route (`SettingsOpenTelemetryView`) and a `settingsPages` entry. The shell
gates both on `isModuleActive('otel')`; the sidebar item additionally gates on
the `otel:manage` scope through the descriptor's `available` getter.

The route name is owned here (`OTEL_SETTINGS_VIEW` in `otel.constants.ts`), not
by the shared `VIEWS` enum. `assertUniqueRouteNames` in `@n8n/frontend-module-sdk`
keeps the names collision-free.

Strings still live in the central `@n8n/i18n` `en.json` under
`settings.opentelemetry.*`. Per-module locales are a later wave.

## Import rules

Import only the n8n platform packages that the guide lists. Never import another module or the shell.
Rules and reasons: [Imports and boundaries](../../../@n8n/module-cli/frontend-module-guide.md#imports-and-boundaries).
