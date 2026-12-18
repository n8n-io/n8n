import { Config, Env } from '@n8n/config';
import { z } from 'zod/v3';

import { INSIGHTS_MAX_AGE_DAYS_DEFAULT } from './insights.constants';

/** A task cadence, which the scheduler rejects unless it is above zero. */
const cadenceSchema = z.coerce.number().positive().finite();

@Config
export class InsightsConfig {
	/**
	 * Set to true to calculate hourly Insights from the execution ledger. If you disable the
	 * ledger, n8n collects raw data instead. Use the same setting on all main and webhook instances.
	 */
	@Env('N8N_INSIGHTS_USE_EXECUTION_LEDGER')
	useExecutionLedger: boolean = false;

	/**
	 * The interval in minutes at which the insights data should be compacted.
	 * Default: 60
	 */
	@Env('N8N_INSIGHTS_COMPACTION_INTERVAL_MINUTES', cadenceSchema)
	compactionIntervalMinutes: number = 60;

	/**
	 * The number of raw insights data to compact in a single batch.
	 * Default: 500
	 */
	@Env('N8N_INSIGHTS_COMPACTION_BATCH_SIZE')
	compactionBatchSize: number = 500;

	/**
	 * The max age in days of hourly insights data to compact.
	 * Default: 90
	 */
	@Env('N8N_INSIGHTS_COMPACTION_HOURLY_TO_DAILY_THRESHOLD_DAYS')
	compactionHourlyToDailyThresholdDays: number = 90;

	/**
	 * The max age in days of daily insights data to compact.
	 * Default: 180
	 */
	@Env('N8N_INSIGHTS_COMPACTION_DAILY_TO_WEEKLY_THRESHOLD_DAYS')
	compactionDailyToWeeklyThresholdDays: number = 180;

	/**
	 * The maximum number of insights data to keep in the buffer before flushing.
	 * Default: 1000
	 */
	@Env('N8N_INSIGHTS_FLUSH_BATCH_SIZE')
	flushBatchSize: number = 1000;

	/**
	 * The interval in seconds at which the insights data should be flushed to the database.
	 * Default: 30
	 */
	@Env('N8N_INSIGHTS_FLUSH_INTERVAL_SECONDS')
	flushIntervalSeconds: number = 30;

	/**
	 * How old (days) insights data must be to qualify for regular deletion.
	 * Default: 365. Values are capped at 730 (two years).
	 */
	@Env('N8N_INSIGHTS_MAX_AGE_DAYS')
	maxAgeDays: number = INSIGHTS_MAX_AGE_DAYS_DEFAULT;

	/**
	 * How often (hours) insights data will be checked for regular deletion.
	 * Default: 24
	 */
	@Env('N8N_INSIGHTS_PRUNE_CHECK_INTERVAL_HOURS', cadenceSchema)
	pruneCheckIntervalHours: number = 24;

	/**
	 * The maximum number of compaction batches to process in a single compaction run.
	 * Set to 0 to disable this limit.
	 */
	@Env('N8N_INSIGHTS_COMPACTION_MAX_BATCHES_PER_RUN')
	compactionMaxBatchesPerRun: number = 1000;

	/**
	 * The maximum runtime in seconds for a single compaction run.
	 * Set to 0 to disable this limit.
	 */
	@Env('N8N_INSIGHTS_COMPACTION_MAX_RUNTIME_SECONDS')
	compactionMaxRuntimeSeconds: number = 300;

	/**
	 * The delay in milliseconds between full compaction batches.
	 */
	@Env('N8N_INSIGHTS_COMPACTION_BATCH_DELAY_MILLISECONDS')
	compactionBatchDelayMilliseconds: number = 100;
}
