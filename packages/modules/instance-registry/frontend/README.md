# @n8n/frontend-module-instance-registry

Frontend feature module. Consumed from source by the editor-ui shell through
`src/app/modules.manifest.ts`; there is no build step and no `dist`.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-instance-registry
pnpm turbo lint --filter=@n8n/frontend-module-instance-registry
pnpm turbo test --filter=@n8n/frontend-module-instance-registry
```

Go through turbo, not `pnpm --filter <pkg> typecheck`: this package is consumed
from source, and on a cold tree its platform dependencies have not been built
yet. Turbo builds them first; the bare pnpm form does not.

## Import rules

- Depend on foundation and platform packages only (`@n8n/design-system`,
  `@n8n/stores`, `@n8n/composables`, `@n8n/i18n`, `@n8n/rest-api-client`,
  `@n8n/api-types`, `@n8n/frontend-module-sdk`). Never import another
  `@n8n/frontend-module-*`, and never import `@/…` from the shell.
- `@n8n/stores` and `@n8n/composables` are **subpath-only** — import
  `@n8n/stores/settings.store`, not `@n8n/stores`.
- Oxlint enforces the no-cross-module rule. `oxlint.config.mts` extends
  `@n8n/oxlint-config/frontend-module`, which fails an import of `@/…` and an
  import of another `@n8n/frontend-module-*`. A declared dependency does not
  change that result.
