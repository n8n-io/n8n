# @n8n/backend-module-model-usage

Records each model call that the instance makes: the model, the tokens, an estimated cost and
who made the call. Capture points in other packages report the calls, and this module receives
the records, stores them and serves them.

The module has the storage, its pruning and the read API for now. A later change adds the pricing.

## Storage

The `model_usage` table has one row for each call. The migration in `@n8n/db` documents each
column.

- The key is `callId`, which the capture point computes from the call. Two capture points that
  see the same call compute the same `callId`, so the second insert is skipped.
- The table has no foreign keys. Rows are written in batches after the call, and the cost history
  must outlive the workflows, projects, users and credentials that it names.
- Some token columns are part of others. `inputTokens` includes `cacheReadTokens` and
  `cacheWriteTokens`, `cacheWriteTokens` includes `cacheWriteLongTtlTokens`, and `outputTokens`
  includes `reasoningTokens`. Do not add them up.
- `ModelUsageRepository` is the only reader and writer of the table.

## Retention

The `model-usage-pruning` system task deletes calls older than the retention period. It runs every
hour, once for the cluster, on a main and never on a worker. It deletes 1,000 rows at a time, so a
big backlog never locks the table for long. A run deletes batches until no old rows are left or the
run is aborted. The table gets a row for each call, so hourly runs stop old rows from building up.

## Read API

Two routes serve the settings page. Both need the `modelUsage:read` scope, which only the owner
and admins have.

| Route | Returns |
|---|---|
| `GET /rest/model-usage/calls` | One page of the calls in a time range, newest first by default, with the names of their workflow, project, user and credential, and the email of who pays |
| `GET /rest/model-usage/summary` | The totals, one total for each UTC day, and the five most expensive workflows, agents (not the system agents of the n8n Assistant), users, credentials and models |

- A range is `from` (included) and `to` (excluded), as ISO date-times. A range that does not end
  after it starts, or that is longer than the retention period or one year, gets a 400. A range
  reads every call in it, so the year limits the work also with a long retention. One day of slack lets
  calendar ranges through, such as a month that crosses a daylight saving change.
- The summary groups users by who pays: the user of the call, or the publisher of the workflow
  for a production run. Agent names come from the agents module, through a lookup in
  `@n8n/backend-services`, because the agents are in a table of another module. Without the
  agents module, agents have no names.
- Each query reads a `finishedAt` range, so the `finishedAt` index serves it.
- Only the main server mounts REST controllers, so workers never serve these routes. They stay
  up with capture off, so the calls recorded before can still be read.
- The frontend reads `enabled` and `retentionDays` from the module settings.

## Settings

| Env var | Purpose |
|---|---|
| `N8N_MODEL_USAGE_ENABLED` | Set to `true` to record model calls |
| `N8N_MODEL_USAGE_RETENTION_DAYS` | How long to keep the calls, in days, from 1 to 36500 |

Until the module is a default module, it also needs `N8N_ENABLED_MODULES=model-usage`.

- The module runs on main and workers, because both run workflows. Webhook processes only queue
  executions, so they do not load it.
- With `N8N_MODEL_USAGE_ENABLED` off, the module records nothing: no sink, no request hook. Each
  new capture feature in the module follows this rule. Pruning still runs, so the calls recorded
  before go away after the retention period. Pruning stops when you remove `model-usage` from
  `N8N_ENABLED_MODULES`, so the rows stay until you add it back.

## Development

The n8n runtime loads the module through the lazy import in
`packages/cli/src/modules/modules.manifest.ts`.

```bash
pnpm turbo typecheck --filter=@n8n/backend-module-model-usage
pnpm turbo lint --filter=@n8n/backend-module-model-usage
pnpm turbo test --filter=@n8n/backend-module-model-usage
pnpm --filter=@n8n/backend-module-model-usage test:postgres   # needs Docker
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
