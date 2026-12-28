# @n8n/backend-module-custom-fields

Backend feature module. The n8n runtime loads the module through the lazy import in
`packages/cli/src/modules/modules.manifest.ts`.

```bash
pnpm turbo typecheck --filter=@n8n/backend-module-custom-fields
pnpm turbo lint --filter=@n8n/backend-module-custom-fields
pnpm turbo test --filter=@n8n/backend-module-custom-fields
```

Go through Turbo. It builds this package's workspace dependencies first.

Read `docs/backend/how-to/build-a-backend-module.md` for the module lifecycle, REST controller,
service, repository, entity, configuration, and testing patterns.

## Custom field storage

The database generates integer IDs for definitions, options, and values. Each value must use
the type of its definition. An option must belong to the same definition as the value.
Only a multi-select field can have more than one value per workflow or agent.

All custom field foreign keys use `ON DELETE CASCADE`. When you delete a definition, the
database deletes its options and all its values. When you delete an option or a user, the
database deletes only the values that reference it. When you delete a workflow or an agent,
the database deletes its values but keeps the definitions and options.

## Import rules

- Do not import from `packages/cli` or from the `n8n` package.
- Declare each workspace and third-party import in this package.
- Export APIs for other packages from `src/index.ts`.
- Keep the module entrypoint in the `./module` export. Do not export it from `src/index.ts`.
  Importing the entrypoint runs the `@BackendModule` decorator.
- Use dynamic imports inside the module entrypoint. This keeps disabled modules unloaded.
- Keep TypeORM imports in entity and repository files. A repository composes a
  file-private `BaseRepository` table and exposes only use-case methods. It does
  not extend `BaseRepository`.
