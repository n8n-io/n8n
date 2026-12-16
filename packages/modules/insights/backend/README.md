# Insights collection

Insights supports two collection modes:

- **Raw collection (default):** n8n buffers Insights data in memory and writes
  it to `insights_raw`. A periodic task aggregates the data into hourly buckets.
- **Execution ledger:** The `insights` fold step writes hourly buckets directly
  during the execution ledger fold.

Set `N8N_INSIGHTS_USE_EXECUTION_LEDGER=true` to use the execution ledger.
If the execution ledger module is disabled, Insights falls back to raw collection.

Both modes use the same compaction and retention tasks.

## Switch modes

Coordinate the switch between modes to prevent missed or duplicate counts.
Rolling deployments that mix collection modes are not supported yet.

- Before you change the setting, let the raw buffers flush and the fold drain
  `execution_ledger`.
- Replay parked `insights` and `_unreadable` rows **before** you change the setting.
  A replay of `_unreadable` runs every registered step, so the order changes the counts.
- Run `n8n execution-ledger:replay` with the same setting as the main instances.
- The switch does not backfill past executions.

## How the fold counts runs

- A run counts in the UTC hour of its ledger event, not the time of the fold or replay.
- A blocked run counts as one failure with zero runtime.
- The current owner and names apply to the full workflow history. A rename or move
  shows after the next fold for that workflow.
- The fold skips runs with no recorded project or no single current owner, including
  runs of deleted workflows.

See the [execution ledger documentation](../../execution-ledger/backend/README.md)
for details on folding and replay.
