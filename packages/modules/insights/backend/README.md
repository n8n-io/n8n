# Insights collection

Insights supports two collection modes:

- **Raw collection (default):** n8n buffers Insights data in memory and writes
  it to `insights_raw`. A periodic task aggregates the data into hourly buckets.
- **Execution ledger:** The `insights` fold step writes hourly buckets directly
  in the same transaction as the execution statistics.

Set `N8N_INSIGHTS_USE_EXECUTION_LEDGER=true` to use the execution ledger.
If the execution ledger module is disabled, Insights falls back to raw collection.

Both modes use the same compaction and retention tasks.

Coordinate the switch between modes to prevent missed or duplicate counts.
Rolling deployments that mix collection modes are not supported yet.

See the [execution ledger documentation](../../execution-ledger/backend/README.md)
for details on folding and replay.
