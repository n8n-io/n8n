import type { ModelAggregate } from '@n8n/api-types';

const tokenFormatter = new Intl.NumberFormat('en-US');

/** `0.4` is `40%`. One decimal at most. */
export const formatRate = (rate: number): string => `${Math.round(rate * 1000) / 10}%`;

/** A small cost keeps four decimals, as the session usage does. A cost below the precision is `<$0.0001`. */
export function formatCostUsd(usd: number): string {
	if (usd === 0) return '$0';
	if (usd < 0.0001) return '<$0.0001';
	return `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;
}

export const formatLatency = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/** A conversation time for people: `18s`, `7m 25s`. */
export function formatDuration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export const formatTokens = (tokens: number): string => tokenFormatter.format(Math.round(tokens));

/** A change as a percent, with its sign: `+25%`, `-62%`, `0%`. */
export function formatSignedPercent(percent: number): string {
	const rounded = Math.round(percent);
	return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

export type DeltaTone = 'better' | 'worse' | 'neutral';

/** Whether a change is good news. A change that is not known, or is zero, is neutral. */
export function deltaTone(
	direction: 'higherIsBetter' | 'lowerIsBetter',
	change: number | null,
): DeltaTone {
	if (change === null || change === 0) return 'neutral';
	const increased = change > 0;
	return increased === (direction === 'higherIsBetter') ? 'better' : 'worse';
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
	const reached = (model: ModelAggregate) => texts.reached(model.achieved, model.runs);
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
			formatDuration,
			'lowerIsBetter',
		),
	];
}

/**
 * Whether the tried model is worth the switch, and what it trades. More goals is better. The same
 * goals at a lower cost, or in less time, is better too, and the verdict keeps what it costs: a
 * faster model that costs a little more says so. Fewer goals says how many it missed.
 */
export type ComparisonVerdict =
	| { kind: 'moreGoals'; count: number }
	| { kind: 'missed'; count: number }
	| {
			kind: 'sameGoals';
			cheaper: boolean;
			costlier: boolean;
			faster: boolean;
			slower: boolean;
	  };

/** Under this rise, a higher cost is "slightly" higher. */
const SLIGHT_RISE = 0.1;

export function comparisonVerdict(now: ModelAggregate, trying: ModelAggregate): ComparisonVerdict {
	if (trying.achieved > now.achieved) {
		return { kind: 'moreGoals', count: trying.achieved - now.achieved };
	}
	if (trying.achieved < now.achieved) {
		return { kind: 'missed', count: now.achieved - trying.achieved };
	}
	const lower = (a: number | null, b: number | null) => a !== null && b !== null && b < a;
	return {
		kind: 'sameGoals',
		cheaper: lower(now.meanCostUsd, trying.meanCostUsd),
		costlier: lower(trying.meanCostUsd, now.meanCostUsd),
		faster: lower(now.meanLatencyMs, trying.meanLatencyMs),
		slower: lower(trying.meanLatencyMs, now.meanLatencyMs),
	};
}

/** More goals, or the same goals at a lower cost or in less time. */
export function isBetter(verdict: ComparisonVerdict): boolean {
	if (verdict.kind === 'moreGoals') return true;
	if (verdict.kind === 'missed') return false;
	return verdict.cheaper || verdict.faster;
}

/** How much more the tried model costs, as a fraction of the cost now. `0` when it is not more. */
export function costRise(now: ModelAggregate, trying: ModelAggregate): number {
	if (!now.meanCostUsd || trying.meanCostUsd === null) return 0;
	return Math.max((trying.meanCostUsd - now.meanCostUsd) / now.meanCostUsd, 0);
}

export const isSlightRise = (rise: number) => rise > 0 && rise < SLIGHT_RISE;

/**
 * The result a History row shows, from the same verdict as the callout. Only the same goals at the
 * same cost and time is "No change".
 */
export type HistoryResult = 'higherGoals' | 'lowerGoals' | 'lowerCost' | 'faster' | 'noChange';

export function historyResult(verdict: ComparisonVerdict): HistoryResult {
	if (verdict.kind === 'moreGoals') return 'higherGoals';
	if (verdict.kind === 'missed') return 'lowerGoals';
	if (verdict.cheaper) return 'lowerCost';
	if (verdict.faster) return 'faster';
	return 'noChange';
}
