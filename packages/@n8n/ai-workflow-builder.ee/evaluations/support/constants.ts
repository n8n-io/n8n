/**
 * Default values shared with the Instance AI pairwise evaluation CLI.
 */
export const DEFAULTS = {
	NUM_JUDGES: 3,
	CONCURRENCY: 5,
	REPETITIONS: 1,
	/** Per-operation timeout (generation / evaluator) */
	TIMEOUT_MS: 20 * 60 * 1000,
} as const;
