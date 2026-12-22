import type { ModelRef } from '@n8n/api-types';

import { modelKeyOf } from '../model-comparison/model-key';
import type { ComparisonRow } from '../repositories/model-comparison.repository';

/**
 * The models that the user tried, as the Quality tab shows them: the newest completed comparison of
 * each model against the model of now. A manual comparison counts when it has one model. A scheduled
 * check counts for each of its models, so the models stay tried when the user removes the manual
 * comparisons. A check tries these models again. The newest model comes first.
 */
export function pickTriedModels(
	comparisons: ComparisonRow[],
	baselineKey: string,
): { models: ModelRef[]; repeats: number } {
	const newestFirst = [...comparisons].sort(
		(a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
	);
	const seen = new Set<string>();
	const models: ModelRef[] = [];
	let repeats = 0;
	for (const comparison of newestFirst) {
		if (comparison.status !== 'completed') continue;
		if (modelKeyOf(comparison.baseline) !== baselineKey) continue;
		if (comparison.trigger !== 'schedule' && comparison.models.length !== 1) continue;
		for (const candidate of comparison.models) {
			const key = modelKeyOf(candidate);
			if (seen.has(key)) continue;
			seen.add(key);
			models.push(candidate);
			repeats = Math.max(repeats, comparison.repeats);
		}
	}
	return { models, repeats };
}
