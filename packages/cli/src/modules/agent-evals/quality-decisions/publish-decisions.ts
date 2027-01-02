export interface Activation {
	userId: string | null;
	author: string;
	at: Date;
	/** `null` when the published version has no model or no credential. */
	modelKey: string | null;
}

export interface TriedComparison {
	id: string;
	createdAt: Date;
	/** The tried models that started a run, with the time that the first run started. */
	candidates: Array<{ modelKey: string; startedAt: Date }>;
}

export interface PublishDecisionRow {
	modelKey: string;
	decision: 'published' | 'undone';
	userId: string | null;
	userName: string;
	/** The time of the decision: the publish, or the publish that undid it. */
	at: Date;
	comparisonId: string;
	publishedAt: Date;
}

/**
 * Finds the models that a user published from a comparison, and the publishes that a
 * later publish undid. `activations` are in order, oldest first. The first publish and
 * a publish with the same model as the one before are not decisions.
 */
export function publishDecisions(
	activations: Activation[],
	comparisons: TriedComparison[],
): PublishDecisionRow[] {
	const decisions = new Map<string, PublishDecisionRow>();
	let previous: string | null = null;

	for (const activation of activations) {
		const { modelKey } = activation;
		if (modelKey === null) continue;
		if (previous === null) {
			previous = modelKey;
			continue;
		}
		if (modelKey === previous) continue;

		const previousDecision = decisions.get(previous);
		if (previousDecision?.decision === 'published') {
			decisions.set(previous, {
				...previousDecision,
				decision: 'undone',
				userId: activation.userId,
				userName: activation.author,
				at: activation.at,
			});
		}

		const comparison = newestComparisonBefore(comparisons, modelKey, activation.at);
		if (comparison) {
			decisions.set(modelKey, {
				modelKey,
				decision: 'published',
				userId: activation.userId,
				userName: activation.author,
				at: activation.at,
				comparisonId: comparison.id,
				publishedAt: activation.at,
			});
		}
		previous = modelKey;
	}

	return [...decisions.values()];
}

function newestComparisonBefore(
	comparisons: TriedComparison[],
	modelKey: string,
	before: Date,
): TriedComparison | undefined {
	let newest: TriedComparison | undefined;
	for (const comparison of comparisons) {
		if (comparison.createdAt >= before) continue;
		// The comparison tried the model only when a run of the model started before the publish.
		const tried = comparison.candidates.some(
			(candidate) => candidate.modelKey === modelKey && candidate.startedAt < before,
		);
		if (!tried) continue;
		if (!newest || comparison.createdAt > newest.createdAt) newest = comparison;
	}
	return newest;
}
