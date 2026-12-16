import type { ModelRef } from '@n8n/api-types';

import { modelKeyOf } from '../model-comparison/model-key';
import type { ComparisonRow } from '../repositories/model-comparison.repository';

/**
 * The models that the user tried, as the Quality tab shows them: the newest completed comparison of
 * each model against the model of now, one model in each. A check tries these models again.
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
		const [candidate, ...others] = comparison.models;
		if (comparison.status !== 'completed' || !candidate || others.length > 0) continue;
		if (modelKeyOf(comparison.baseline) !== baselineKey) continue;
		const key = modelKeyOf(candidate);
		if (seen.has(key)) continue;
		seen.add(key);
		models.push(candidate);
		repeats = Math.max(repeats, comparison.repeats);
	}
	return { models, repeats };
}
