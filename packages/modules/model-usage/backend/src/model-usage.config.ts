import { Config, Env } from '@n8n/config';
import { z } from 'zod/v4';

/** The longest month, so that a monthly report always finds the whole previous month. */
const RETENTION_DAYS_DEFAULT = 31;

const RETENTION_DAYS_MIN = 1;

/** About 100 years: the highest retention that a user can set, which in practice keeps every call. */
const RETENTION_DAYS_MAX = 36_500;

const retentionDaysSchema = z.coerce.number().int().min(RETENTION_DAYS_MIN).max(RETENTION_DAYS_MAX);

@Config
export class ModelUsageConfig {
	/**
	 * Whether n8n records each call that this instance makes to an AI model: the model, the
	 * tokens, an estimated cost and who made the call. Set to true to turn it on. It also needs
	 * `model-usage` in `N8N_ENABLED_MODULES`.
	 */
	@Env('N8N_MODEL_USAGE_ENABLED')
	enabled: boolean = false;

	/**
	 * How long n8n keeps recorded AI model calls, in days. n8n deletes older calls, also after you
	 * turn recording off. Enter a whole number from 1 to 36500.
	 */
	@Env('N8N_MODEL_USAGE_RETENTION_DAYS', retentionDaysSchema)
	retentionDays: number = RETENTION_DAYS_DEFAULT;
}
