import { Config, Env } from '@n8n/config';
import { z } from 'zod/v3';

/** Matches the default retention of daily execution limit counts (one year and two months). */
const PARKED_RETENTION_DAYS_DEFAULT = 430;

const PARKED_RETENTION_DAYS_MIN = 31;

/** About 100 years. A much larger value gives a cutoff that is not a valid date. */
const PARKED_RETENTION_DAYS_MAX = 36_500;

const retentionDaysSchema = z.coerce
	.number()
	.int()
	.min(PARKED_RETENTION_DAYS_MIN)
	.max(PARKED_RETENTION_DAYS_MAX);

@Config
export class ExecutionLedgerConfig {
	/**
	 * How long n8n keeps parked execution ledger rows, in days. n8n deletes older
	 * rows once a day. Enter a whole number from 31 to 36500.
	 */
	@Env('N8N_EXECUTION_LEDGER_PARKED_RETENTION_DAYS', retentionDaysSchema)
	parkedRetentionDays: number = PARKED_RETENTION_DAYS_DEFAULT;
}
