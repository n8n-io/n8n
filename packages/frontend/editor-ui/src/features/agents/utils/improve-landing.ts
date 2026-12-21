/**
 * The numbers of the Improve tab: one row for each model on the gold cases, and how each one moved
 * against the model of now. Pure, so the rules stay testable without the page.
 */
import type { ModelAggregate } from '@n8n/api-types';

import { rateChangeToPoints } from '@/features/agents/utils/comparison-format';

export type LandingMetricId = 'goals' | 'cost' | 'time';
export type LandingTone = 'better' | 'worse' | 'same';
/**
 * What the Improve tab shows under now: a suggestion, a short note, or nothing. `neutral` is for
 * real comparisons: until the backend recommends a model, the tab makes no claim about them.
 */
export type ImproveSlotState = 'suggestion' | 'few' | 'none' | 'neutral';

/**
 * A change in words, before i18n: a percent up or down, a count of goals, or a change of the goal
 * rate in percentage points.
 */
export type LandingDelta =
	| { kind: 'percent'; direction: 'up' | 'down'; percent: number }
	| { kind: 'goals'; direction: 'more' | 'fewer'; count: number }
	| { kind: 'points'; direction: 'up' | 'down'; points: number }
	| { kind: 'same' };

export interface LandingValue {
	goals?: { reached: number; total: number };
	/** `null` when the cost is not known. */
	usd?: number | null;
	/** `null` when the time is not known. */
	ms?: number | null;
}

/** The numbers of one model on the gold cases. */
export interface ModelNumbers {
	reached: number;
	total: number;
	costUsd: number | null;
	durationMs: number | null;
}

/** One cell of a model row: the value, and its change against the model of now. */
export interface ModelCell {
	id: LandingMetricId;
	value: LandingValue;
	/** `null` on the row of now, and on rows that show no change, such as "At launch". */
	delta: LandingDelta | null;
	tone: LandingTone;
}

export function formatChatTime(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 90) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

const shortDateFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/** `Dec 20`, in the language of the browser. */
export function formatShortDate(iso: string): string {
	return shortDateFormatter.format(new Date(iso));
}

/** `$0.120`, `$0.0153`: four decimals under a cent, so a small cost does not read as zero. */
export function formatChatCost(usd: number): string {
	return `$${usd.toFixed(usd < 0.01 ? 4 : 3)}`;
}

/**
 * The design demos of the Improve tab, from `?improveDemo=`. A demo shows only fixture data. It
 * never shows together with real data.
 */
export const IMPROVE_DEMO_QUERY_PARAM = 'improveDemo';
export type ImproveDemo = 'suggestion' | 'good' | 'few-examples';
const IMPROVE_DEMOS: readonly ImproveDemo[] = ['suggestion', 'good', 'few-examples'];

/** The demo that the URL asks for, or `null` for real data. */
export function parseImproveDemo(value: unknown): ImproveDemo | null {
	return IMPROVE_DEMOS.find((demo) => demo === value) ?? null;
}

/**
 * What the Improve tab shows under now. With real data (no demo), nothing: the tab makes no claim
 * until the backend recommends a model. A demo shows the suggestion, the note that all is good, or
 * the note for too few examples.
 */
export function improveSlotState(demo: ImproveDemo | null): ImproveSlotState {
	if (demo === 'suggestion') return 'suggestion';
	if (demo === 'good') return 'none';
	if (demo === 'few-examples') return 'few';
	return 'neutral';
}

/** The numbers of one model in a comparison report. Only graded runs count for the goals. */
export function aggregateNumbers(aggregate: ModelAggregate): ModelNumbers {
	return {
		reached: aggregate.achieved,
		total: aggregate.achieved + aggregate.notAchieved,
		costUsd: aggregate.meanCostUsd,
		durationMs: aggregate.meanLatencyMs,
	};
}

function percentDelta(from: number | null, to: number | null): LandingDelta | null {
	if (from === null || to === null || !from) return null;
	const percent = Math.round(((to - from) / from) * 100);
	if (percent === 0) return { kind: 'same' };
	return { kind: 'percent', direction: percent < 0 ? 'down' : 'up', percent: Math.abs(percent) };
}

const percentTone = (delta: LandingDelta | null): LandingTone =>
	delta?.kind !== 'percent' ? 'same' : delta.direction === 'down' ? 'better' : 'worse';

/**
 * The share of goals reached, so rows with a different number of runs compare fairly. `null` when
 * no run is graded: an unknown rate is not a rate of zero.
 */
const goalRate = (numbers: ModelNumbers) =>
	numbers.total ? numbers.reached / numbers.total : null;

/**
 * The cells of a model row. With `now`, each cell also says how it moved against the model of now:
 * more goals is better, lower cost and time are better. When the two rows have the same number of
 * graded runs, the goals change is a count. Otherwise it is the change of the goal rate in
 * percentage points. When a row has no graded run, the goals change is not known and shows no
 * delta.
 */
export function modelCells(numbers: ModelNumbers, now?: ModelNumbers): ModelCell[] {
	const goals = { reached: numbers.reached, total: numbers.total };
	if (!now) {
		return [
			{ id: 'goals', value: { goals }, delta: null, tone: 'same' },
			{ id: 'cost', value: { usd: numbers.costUsd }, delta: null, tone: 'same' },
			{ id: 'time', value: { ms: numbers.durationMs }, delta: null, tone: 'same' },
		];
	}
	let goalsDelta: LandingDelta | null;
	let goalsTone: LandingTone;
	const rate = goalRate(numbers);
	const nowRate = goalRate(now);
	if (rate === null || nowRate === null) {
		goalsDelta = null;
		goalsTone = 'same';
	} else if (numbers.total === now.total) {
		const diff = numbers.reached - now.reached;
		goalsDelta =
			diff === 0
				? { kind: 'same' }
				: { kind: 'goals', direction: diff > 0 ? 'more' : 'fewer', count: Math.abs(diff) };
		goalsTone = diff === 0 ? 'same' : diff > 0 ? 'better' : 'worse';
	} else {
		const points = rateChangeToPoints(rate - nowRate);
		goalsDelta =
			points === 0
				? { kind: 'same' }
				: { kind: 'points', direction: points > 0 ? 'up' : 'down', points: Math.abs(points) };
		goalsTone = points === 0 ? 'same' : points > 0 ? 'better' : 'worse';
	}
	const cost = percentDelta(now.costUsd, numbers.costUsd);
	const time = percentDelta(now.durationMs, numbers.durationMs);
	return [
		{ id: 'goals', value: { goals }, delta: goalsDelta, tone: goalsTone },
		{ id: 'cost', value: { usd: numbers.costUsd }, delta: cost, tone: percentTone(cost) },
		{ id: 'time', value: { ms: numbers.durationMs }, delta: time, tone: percentTone(time) },
	];
}

/**
 * The metrics each row wins: the most goals, the lowest cost, the shortest time. A metric has a
 * winner only when one row alone has the best value, so a tie names nobody. A row with an unknown
 * value does not take part in that metric.
 */
export function metricWinners(
	rows: Array<{ id: string; numbers: ModelNumbers }>,
): Record<string, LandingMetricId[]> {
	const winners: Record<string, LandingMetricId[]> = {};
	const pick = (id: LandingMetricId, score: (numbers: ModelNumbers) => number | null) => {
		const scored = rows
			.map((row) => ({ id: row.id, score: score(row.numbers) }))
			.filter((row): row is { id: string; score: number } => row.score !== null);
		if (scored.length < 2) return;
		const best = Math.max(...scored.map((row) => row.score));
		const top = scored.filter((row) => row.score === best);
		if (top.length !== 1) return;
		winners[top[0].id] = [...(winners[top[0].id] ?? []), id];
	};
	pick('goals', goalRate);
	pick('cost', (numbers) => (numbers.costUsd === null ? null : -numbers.costUsd));
	pick('time', (numbers) => (numbers.durationMs === null ? null : -numbers.durationMs));
	return winners;
}
