# @n8n/backend-module-model-usage

Records each model call that the instance makes: the model, the tokens, an estimated cost and
who made the call. Capture points in other packages will report the calls, and this module will
receive the records, store them and serve them.

The module has the storage and its pruning for now. Later changes add the capture, the pricing and
the endpoints.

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

## Capture

Three kinds of capture points report calls. They get their hooks only with capture on.

- **Agents and the n8n Assistant** report through the process sink that `init()` sets.
- **Model nodes**, such as the LangChain chat models, find the collector at
  `additionalData['model-usage'].sink`. The module gives it in `context()`.
- **Nodes that call a model over HTTP**, such as the HTTP Request node, vendor nodes and community
  nodes. The request helpers in `n8n-core` ask `additionalData['model-usage'].inspectRequest` about
  each request. The detector decides whether the request is a model call. For a model call, the
  inspector reads the usage from the whole or streamed response and writes one record with
  `capturedBy: 'http'`.

For HTTP calls:

- The host that bills the call is AWS Bedrock for both Bedrock formats, `google-vertex-anthropic`
  for Claude on Vertex AI, else the provider of the node credential (a DeepSeek credential in the
  OpenAI format means `deepseek`), else the provider of the response format.
- The model is the one in the response, else the requested one, else `unknown`.
- The inspector reads SSE, line-delimited JSON (Ollama), JSON and the AWS event stream. A stream
  that stops early records what it read.
- A stream without usage gets an estimate of one token for each 4 characters, and the row has
  `usageEstimated`. There is no tokenizer, because it would block the event loop.
- A response without usage records nothing. The
  `n8n_model_usage_calls_without_usage_total{api_format}` counter counts these calls.
- Core never shows the inspector a request of a language model sub-node, because LangChain
  capture records it. So no call is counted twice.

## Retention

The `model-usage-pruning` system task deletes calls older than the retention period. It runs every
hour, once for the cluster, on a main and never on a worker. It deletes 1,000 rows at a time, so a
big backlog never locks the table for long. A run deletes batches until no old rows are left or the
run is aborted. The table gets a row for each call, so hourly runs stop old rows from building up.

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
