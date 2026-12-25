# @n8n/frontend-module-roles

Frontend feature module. Consumed from source by the editor-ui shell through
`src/app/modules.manifest.ts`; there is no build step and no `dist`.

Read the full guide at `packages/@n8n/module-cli/frontend-module-guide.md`. It gives the
descriptor contract, the registration points and the known problems. This README gives a
summary only.

## What this module holds

The roles settings page (`/settings/roles`), the instance and project role editors, and the
role pickers that other settings pages use. The roles store is not here: it is
`@n8n/stores/roles.store`.

The shell imports these from `src/index.ts`:

- `RolesModule`, through the `./roles.module` subpath, so the boot chunk stays small.
- `RoleSelectDropdown` and `CustomRolesUpgradeModal`.
- `useHiddenRoleResources`, `countInstancePermissions` and `countGrantedInstancePermissions`.

## No backend module

No backend module has the id `roles`, so `isModuleActive('roles')` is always false. Do not add
the `'custom'` middleware to a route, and do not add `settingsPages` or `placeholderPage`. Each
one hides the roles pages from every user. The settings sidebar link stays in the shell
(`useSettingsItems.ts`). `src/roles.module.test.ts` checks this.

## Dialogs

Three dialogs (`CustomRolesUpgradeModal`, `RoleContactAdminModal` and
`DeleteInstanceRoleModal`) attach to the modals container of the shell, `#app-modals`. The
test setup in `src/__tests__/setup.ts` adds that container before each test.

```bash
pnpm turbo typecheck --filter=@n8n/frontend-module-roles
pnpm turbo lint --filter=@n8n/frontend-module-roles
pnpm turbo lint:styles --filter=@n8n/frontend-module-roles
pnpm turbo test --filter=@n8n/frontend-module-roles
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
