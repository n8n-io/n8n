import { createHash } from 'node:crypto';

import type { EvalResultsJudge } from './schema';

/**
 * The model judges that this process asked for a verdict. One harness process is one run, so
 * the writers put this list in `eval-results.json`. Two runs are only comparable when their
 * judges are the same.
 */
const usedJudges = new Map<string, EvalResultsJudge>();

/** Call it where a judge is made, with the settings that the call really uses. */
export function recordJudge({
	name,
	model,
	effort,
	prompt,
}: { name: string; model: string; effort?: string; prompt: string }): void {
	const judge: EvalResultsJudge = {
		name,
		model,
		...(effort ? { effort } : {}),
		promptHash: createHash('sha256').update(prompt).digest('hex').slice(0, 12),
	};
	usedJudges.set(JSON.stringify(judge), judge);
}

/** Sorted, because the order of the calls differs between runs. */
export function listUsedJudges(): EvalResultsJudge[] {
	return [...usedJudges.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, judge]) => judge);
}

export function resetUsedJudges(): void {
	usedJudges.clear();
}
