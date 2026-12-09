import { z } from 'zod/v4';

export const positiveIntSchema = z.coerce.number().int().positive();
export const nonnegativeIntSchema = z.coerce.number().int().nonnegative();

/**
<<<<<<< HEAD
=======
 * A jitter ratio: a fraction in [0, 1). 0 disables jitter; 1 or above would
 * allow a zero or negative delay between ticks, so they are rejected.
 */
export const jitterRatioSchema = z.coerce.number().nonnegative().lt(1);

/**
>>>>>>> e2e65415 (refactor(core): Move @n8n/config and the workflow settings scope to zod/v4 (no-changelog) (#46734))
 * A concurrency cap: a positive integer, or `-1` for unlimited — the convention already
 * used by `N8N_CONCURRENCY_PRODUCTION_LIMIT`.
 *
 * `0` is rejected rather than read as unlimited, since it would otherwise be ambiguous
 * with "admit nothing". An invalid value warns and falls back to the field's default.
 */
export const concurrencyLimitSchema = z.coerce
	.number()
	.int()
	.refine((n) => n === -1 || n > 0, {
		message: 'must be a positive integer, or -1 for unlimited',
	});
