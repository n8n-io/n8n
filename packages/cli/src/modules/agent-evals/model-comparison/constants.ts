import {
	MODEL_COMPARISON_MAX_MODELS,
	MODEL_COMPARISON_MAX_REPEATS,
	MODEL_COMPARISON_MAX_RUNS,
	MODEL_COMPARISON_MIN_REPEATS,
} from '@n8n/api-types';

/** The request schema caps the same limits, so a large request stops before the planner. */
export const MAX_RUNS_PER_COMPARISON = MODEL_COMPARISON_MAX_RUNS;
export const MAX_MODELS = MODEL_COMPARISON_MAX_MODELS;
export const MIN_REPEATS = MODEL_COMPARISON_MIN_REPEATS;
export const MAX_REPEATS = MODEL_COMPARISON_MAX_REPEATS;
/** How many runs of one comparison run at the same time. */
export const MAX_PARALLEL_RUNS = 3;
export const DEFAULT_REPEATS = 3;
/** How many comparisons one instance runs at the same time. An agent has at most one. */
export const MAX_RUNNING_COMPARISONS = 5;
/** A running job writes the time to its comparison this often. */
export const HEARTBEAT_INTERVAL_MS = 30_000;
/**
 * A comparison that is not finished and has no heartbeat for this long has no job: its instance stopped.
 * Every instance looks for such comparisons this often and ends them.
 */
export const STALE_AFTER_MS = 2 * 60_000;
/** How long a delete waits for a cancelled job to end before it deletes the rows. */
export const STOP_TIMEOUT_MS = 30_000;
/** Why a scheduled check started no more runs. */
export const SPEND_CAP_USED_UP = 'The spend cap of the check is used up.';
