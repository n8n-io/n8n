# Insights collection

Insights supports two collection modes:

- **Raw collection (default):** n8n buffers Insights data in memory and writes
  it to `insights_raw`. A periodic task aggregates the data into hourly buckets.
- **Execution ledger:** The `insights` fold step writes hourly buckets directly
  during the execution ledger fold.

Set `N8N_INSIGHTS_USE_EXECUTION_LEDGER=true` to use the execution ledger.
If the execution ledger module is disabled, Insights falls back to raw collection.

Both modes use the same compaction and retention tasks.

## Switch modes or roll back

Do not mix collection modes in a rolling deployment. This can cause missed or
duplicate counts. The switch does not backfill past executions.

1. Pause new work and let active executions finish. Keep the old settings until
   the raw buffers flush and the fold drains the pending rows in `execution_ledger`.
   Check the logs for flush errors. Do not clear the ledger.
2. Resolve and replay parked `insights` and `_unreadable` rows before you change the
   setting. Use the same settings as the main instances. To replay only the Insights
   step, run `n8n execution-ledger:replay --step insights`. A replay of `_unreadable`
   runs every registered step. See the
   [replay instructions](../../execution-ledger/backend/README.md#parked-rows-replay-and-prune).
3. Shut down all instances that collect or fold Insights. Set
   `N8N_INSIGHTS_USE_EXECUTION_LEDGER=true` to use the ledger or set it to
   `false` to return to raw collection. Restart those instances with the same
   setting before you resume work.

## How the fold counts runs

- A run counts in the UTC hour of its ledger event, not the time of the fold or replay.
- Ledger mode includes eligible `n8n execute` runs. It also includes runs that queue
  recovery or startup recovery marks as crashed without recovered run data. Raw
  collection does not see these runs. Failure and billable counts can increase after
  the switch.
- A blocked run counts as one failure with zero runtime and is not billable.
- A run that recovery marks as crashed without recovered run data has zero runtime.
  Recovery knows when it found the run, not when the run stopped.
- The current owner and names apply to the full workflow history. A rename or move
  shows after the next fold for that workflow.
- The fold skips runs with no recorded project or no current owner. This includes
  runs of deleted workflows. The fold also skips workflows with more than one
  owner instead of selecting a project.

See the [execution ledger documentation](../../execution-ledger/backend/README.md)
for details on folding and replay.
