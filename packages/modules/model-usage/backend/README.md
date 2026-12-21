# @n8n/backend-module-model-usage

Records each model call that the instance makes: the model, the tokens, an estimated cost and
who made the call. Capture points in other packages report the calls, and this module receives
the records, stores them and serves them.

The module has the storage, its pruning, the pricing and the read API.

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
- Vertex AI Gemini paths bill as `google-vertex`, and Azure OpenAI deployment paths as
  `azure-openai`, also when a generic credential pays.
- The model is the one in the response, else the requested one, else `unknown`. Bedrock and Claude
  on Vertex AI take the model of the path first, because their prices list that ID.
- The inspector reads SSE, line-delimited JSON (Ollama), JSON and the AWS event stream. A stream
  that stops early records what it read. A stream that closes before any chunk records and counts
  nothing.
- An OpenAI-format SSE stream without usage gets an estimate of one token for each 4 characters,
  and the row has `usageEstimated`. There is no tokenizer, because it would block the event loop.
  Streams in other formats without usage record nothing.
- A response without usage records nothing. The
  `n8n_model_usage_calls_without_usage_total{api_format}` counter counts these calls.
- Core never shows the inspector a request of a language model sub-node, because LangChain
  capture records it. So no call is counted twice.

## Retention

The `model-usage-pruning` system task deletes calls older than the retention period. It runs every
hour, once for the cluster, on a main and never on a worker. It deletes 1,000 rows at a time, so a
big backlog never locks the table for long. A run deletes batches until no old rows are left or the
run is aborted. The table gets a row for each call, so hourly runs stop old rows from building up.

## Pricing

Each call gets an estimated cost in USD when the collector writes it. The prices come from a price
source behind the `PriceSource` interface. `ModelUsagePricing` chooses the source, and today it is
always models.dev.

- The models.dev source loads in the background at the first lookup and then once a day. A lookup
  never waits for a load. A failed load, or a response without prices, keeps the last good prices
  and tries again an hour later. A model with a negative price is not priced.
- A call gets `estimatedCostUsd = NULL` when no prices are loaded yet or the source does not know
  its model. `ollama` is never priced, because its price depends on the server.
- A call that used a unit without a price, such as a web search, also gets `NULL`: a cost without
  that unit would be too low, and it would never be corrected. models.dev has no unit prices.
- models.dev lists the cache write with the 5-minute lifetime. A write with the 1-hour lifetime
  costs 1.6 times that rate, and a model without a write price pays 1.25 times its input price.
  The agents runtime uses the same rules, so both give a call the same cost.
- A streamed call of a LangChain Anthropic model has no count of its 1-hour cache writes, because
  LangChain drops it. Its writes get the 5-minute rate, so the cost is too low.
- Batch discounts are not priced. A call paid with Gateway credits gets the same price as other
  calls.

The `model-usage-repricing` system task prices the calls without a price. It runs every 15
minutes, once for the cluster, and reads 1,000 calls at a time in call ID order. It runs only with
`N8N_MODEL_USAGE_ENABLED` on.

- After a model gets a price, it reads every call without a price within the retention period.
  A change of an existing price starts no such pass, because a stored cost never changes.
- Otherwise, it reads only the calls since its last complete pass, minus one hour. Each
  process loads its own prices, so a worker can store calls before its prices load.
- A pass that stops at its timeout, or fails, continues at the next run after the last call ID
  that it read.
- Calls that already have a price are not priced again.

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
