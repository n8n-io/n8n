import type { ModelAggregate } from '@n8n/api-types';

import { formatChatTime } from '@/features/agents/utils/quality-landing';

/** `0.4` is `40%`. One decimal at most. */
export const formatRate = (rate: number): string => `${Math.round(rate * 1000) / 10}%`;

/** A small cost keeps four decimals, as the session usage does. A cost below the precision is `<$0.0001`. */
export function formatCostUsd(usd: number): string {
	if (usd === 0) return '$0';
	if (usd < 0.0001) return '<$0.0001';
	return `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;
}

export interface ComparisonBlockTexts {
	reached: (achieved: number, runs: number) => string;
	reachedCaption: string;
	perConversation: string;
	unknown: string;
}

/** The numbers of the comparison block, baseline against one candidate. */
export function comparisonBlockMetrics(
	now: ModelAggregate,
	trying: ModelAggregate,
	texts: ComparisonBlockTexts,
) {
	/** The better side, or none for a tie (equal as shown) or an unknown value. */
	const better = (
		a: number | null,
		b: number | null,
		shownA: string,
		shownB: string,
		direction: 'higherIsBetter' | 'lowerIsBetter',
	): 'now' | 'trying' | undefined => {
		if (a === null || b === null || shownA === shownB) return undefined;
		return b > a === (direction === 'higherIsBetter') ? 'trying' : 'now';
	};
	const metric = (
		id: string,
		caption: string,
		a: number | null,
		b: number | null,
		format: (value: number) => string,
		direction: 'higherIsBetter' | 'lowerIsBetter',
	) => {
		const shownA = a === null ? texts.unknown : format(a);
		const shownB = b === null ? texts.unknown : format(b);
		const side = better(a, b, shownA, shownB, direction);
		return {
			id,
			...(caption ? { caption } : {}),
			now: shownA,
			trying: shownB,
			...(side ? { better: side } : {}),
		};
	};
	const reached = (model: ModelAggregate) =>
		model.graded === 0 ? texts.unknown : texts.reached(model.achieved, model.graded);
	return [
		{
			...metric(
				'reached',
				texts.reachedCaption,
				now.achievedRate,
				trying.achievedRate,
				formatRate,
				'higherIsBetter',
			),
			now: reached(now),
			trying: reached(trying),
		},
		// One row per model: the goals, the cost and the time per conversation.
		metric('cost', '', now.meanCostUsd, trying.meanCostUsd, formatCostUsd, 'lowerIsBetter'),
		metric(
			'time',
			texts.perConversation,
			now.meanLatencyMs,
			trying.meanLatencyMs,
			formatChatTime,
			'lowerIsBetter',
		),
	];
}
