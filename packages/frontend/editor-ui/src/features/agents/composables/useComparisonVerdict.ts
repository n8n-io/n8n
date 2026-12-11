import type { ModelAggregate } from '@n8n/api-types';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, toValue, type MaybeRefOrGetter } from 'vue';

import {
	comparisonVerdict,
	costRise,
	historyResult,
	isBetter,
	isSlightRise,
	type ComparisonVerdict,
} from '@/features/agents/utils/comparison-format';

const shortModel = (model: string) => model.split('/').pop() ?? model;

/** Where the callout under the run rows points: the "Trying" column of their grid. Keep it in step with the compare grid of `AgentRunRows.vue`. */
export const RUN_ROWS_CALLOUT = {
	columns: 'minmax(0, 1fr) 8.5rem 8.5rem',
	gap: 'var(--spacing--2xs)',
	inset: 'calc(var(--spacing--xs) + var(--border-width))',
	notchColumn: 3,
} as const;

/** The i18n key of the callout line for a verdict. Each one that is better ends with "Switch to …?". */
function verdictKey(verdict: ComparisonVerdict, rise: number): BaseTextKey {
	switch (verdict.kind) {
		case 'moreGoals':
			return 'agentQuality.landing.switchQuestion';
		case 'missed':
			return 'agentComparison.verdict.missed';
		case 'sameGoals':
			if (verdict.cheaper) {
				return verdict.slower
					? 'agentComparison.verdict.lowerCostSlower'
					: 'agentComparison.verdict.lowerCost';
			}
			if (verdict.faster) {
				if (!verdict.costlier) return 'agentComparison.verdict.faster';
				return isSlightRise(rise)
					? 'agentComparison.verdict.fasterSlightCost'
					: 'agentComparison.verdict.fasterHigherCost';
			}
			return verdict.costlier
				? 'agentComparison.verdict.noGainCost'
				: 'agentComparison.verdict.noGain';
	}
}

/** Why the model was tried, from what its run found. */
function whyKey(verdict: ComparisonVerdict): BaseTextKey {
	if (verdict.kind === 'moreGoals') return 'agentQuality.why.goals';
	if (verdict.kind === 'sameGoals' && verdict.cheaper) return 'agentQuality.why.cheaper';
	if (verdict.kind === 'sameGoals' && verdict.faster) return 'agentQuality.why.faster';
	return 'agentQuality.why.plain';
}

/**
 * One reading of a comparison, for every place that talks about it: the callout line, the lead-in
 * of the page and the result of the History row. A question when the tried model is better, with
 * what it trades, and a plain statement of why it is not otherwise.
 */
export function useComparisonVerdict(
	now: MaybeRefOrGetter<ModelAggregate | undefined>,
	trying: MaybeRefOrGetter<ModelAggregate | undefined>,
) {
	const i18n = useI18n();

	const verdict = computed(() => {
		const [a, b] = [toValue(now), toValue(trying)];
		return a && b ? comparisonVerdict(a, b) : null;
	});

	const better = computed(() => (verdict.value ? isBetter(verdict.value) : false));
	const result = computed(() => (verdict.value ? historyResult(verdict.value) : 'noChange'));

	const text = computed(() => {
		const [a, b, value] = [toValue(now), toValue(trying), verdict.value];
		if (!a || !b || !value) return '';
		const count = value.kind === 'missed' ? value.count : 1;
		return i18n.baseText(verdictKey(value, costRise(a, b)), {
			adjustToNumber: count,
			interpolate: {
				model: shortModel(b.model),
				current: shortModel(a.model),
				count: String(count),
			},
		});
	});

	/** The lead-in of a comparison page: why the model was tried, on how many examples. */
	function why(examples: number): string {
		const [a, b, value] = [toValue(now), toValue(trying), verdict.value];
		if (!a || !b || !value) return '';
		return i18n.baseText(whyKey(value), {
			adjustToNumber: examples,
			interpolate: {
				model: shortModel(b.model),
				current: shortModel(a.model),
				count: String(examples),
			},
		});
	}

	return { verdict, better, result, text, why };
}
