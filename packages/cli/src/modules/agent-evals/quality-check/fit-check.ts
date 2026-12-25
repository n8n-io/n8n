import type { ModelRef } from '@n8n/api-types';

import { MAX_MODELS, MAX_RUNS_PER_COMPARISON } from '../model-comparison/constants';

/**
 * Makes a check fit the limits of one comparison. A check holds every tried model, so it can be
 * larger than each comparison that tried them. It keeps the newest models (the list comes newest
 * first), lowers the repeats first, then drops the oldest models. `null` when one model on one repeat
 * is still above the run limit: only fewer gold cases help then.
 */
export function fitCheck(
	models: ModelRef[],
	repeats: number,
	cases: number,
): { models: ModelRef[]; repeats: number } | null {
	let kept = models.slice(0, MAX_MODELS);
	let fitted = repeats;
	const runs = () => (1 + kept.length) * fitted * cases;
	while (runs() > MAX_RUNS_PER_COMPARISON && fitted > 1) fitted--;
	while (runs() > MAX_RUNS_PER_COMPARISON && kept.length > 1) kept = kept.slice(0, -1);
	return runs() > MAX_RUNS_PER_COMPARISON ? null : { models: kept, repeats: fitted };
}

export const tooManyRuns = (cases: number) =>
	`A check of one model on ${cases} gold cases needs more than ${MAX_RUNS_PER_COMPARISON} runs. Remove some gold cases.`;
