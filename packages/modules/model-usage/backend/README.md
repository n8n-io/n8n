# @n8n/backend-module-model-usage

Records each model call that the instance makes: the model, the tokens, an estimated cost and
who made the call. Capture points in other packages report calls through
`@n8n/ai-utilities/model-usage`. This module receives the records, stores them and serves them.

The module is a shell for now. Later changes add the storage, the pricing and the endpoints.

## Settings

| Env var | Purpose |
|---|---|
| `N8N_MODEL_USAGE_ENABLED` | Set to `true` to record model calls |

Until the module is a default module, it also needs `N8N_ENABLED_MODULES=model-usage`.

- The module runs on main and workers, because both run workflows. Webhook processes only queue
  executions, so they do not load it.
- With `N8N_MODEL_USAGE_ENABLED` off, the module sets up nothing: no sink, no request hook, no
  tasks. Each new feature in the module follows this rule.

## Development

The n8n runtime loads the module through the lazy import in
`packages/cli/src/modules/modules.manifest.ts`.

```bash
pnpm turbo typecheck --filter=@n8n/backend-module-model-usage
pnpm turbo lint --filter=@n8n/backend-module-model-usage
pnpm turbo test --filter=@n8n/backend-module-model-usage
```

Go through Turbo. It builds this package's workspace dependencies first.

Read `docs/backend/how-to/build-a-backend-module.md` for the module lifecycle, REST controller,
service, repository, entity, configuration, and testing patterns.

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
