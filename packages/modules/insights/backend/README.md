# Insights collection

By default, main and webhook instances buffer Insights and write them to `insights_raw`.
Compaction adds these rows to hourly totals. Set `N8N_INSIGHTS_USE_EXECUTION_LEDGER=true`
to let the `insights` fold step write hourly totals directly instead. The execution ledger
must be enabled. If it is disabled, n8n logs a warning and uses raw collection.

Both modes use the same daily and weekly compaction and retention tasks. Compaction still
processes any remaining raw rows. The switch does not backfill past executions.

## Switch writers or roll back

Do not use a rolling deployment for this switch. A main instance can claim a batch that
another instance has already counted or expects the fold to count. Never clear the ledger.
Other features also use it.

1. Pause new work and wait for active executions to finish. Keep the old settings while
   the raw buffers flush and the main instances drain `execution_ledger`. Check that no
   pending rows remain and that the logs show no flush errors.
2. Check `execution_ledger_parked`. Resolve and replay parked `insights` and `_unreadable`
   rows **before** you change the registered steps. Replay of `_unreadable` runs every
   registered step. Changing that set first can cause missed or duplicate counts.
3. Stop all main and webhook instances gracefully. Set `N8N_INSIGHTS_USE_EXECUTION_LEDGER`
   to `true` to switch to the fold, or to `false` to roll back to raw collection. Restart
   all main and webhook instances with the same settings before you resume work.

## Replay and attribution

Use the same version, database, module settings and `N8N_INSIGHTS_USE_EXECUTION_LEDGER`
value for replay as for the main instances. After you fix a failed Insights step, run
`n8n execution-ledger:replay --step insights`. This counts the parked rows for Insights only.
See [execution ledger replay](../../execution-ledger/backend/README.md#parked-rows-replay-and-prune)
for `_unreadable` rows and retention.

The fold uses the UTC hour of the ledger event, not the time of the hook or replay.
It uses the saved minutes recorded for each run. A blocked run counts as one failure,
with no billable execution and zero runtime. Raw collection can record elapsed time for a
blocked run if it has a stop time. If the stop time is missing, the ledger records zero
runtime and the raw collector omits the runtime row.

The current owner and names apply to the full workflow history. The fold skips runs with
no recorded project or no single current owner, including deleted workflows. A late replay
can add an expired hour. The next pruning task removes it.
