/**
 * The numbers of the Quality tab: one row for each model on the examples, and how each one moved
 * against the model of now. Pure, so the rules stay testable without the page.
 */
export type LandingMetricId = 'goals' | 'cost' | 'time';
export type LandingTone = 'better' | 'worse' | 'same';
/**
 * What the Quality tab shows under now: a scheduled check that runs, a note when there are too few
 * examples, or nothing.
 */
export type ImproveSlotState = 'checking' | 'few' | 'none';

/** A change in words, before i18n: a percent up or down, or a count of goals. */
export type LandingDelta =
	| { kind: 'percent'; direction: 'up' | 'down'; percent: number }
	| { kind: 'goals'; direction: 'more' | 'fewer'; count: number }
	| { kind: 'same' };

export interface LandingValue {
	goals?: { reached: number; total: number };
	usd?: number;
	ms?: number;
	/** The backend could not measure the value, for example the cost of a model without a price. */
	unknown?: true;
}

function percentDelta(from: number, to: number): LandingDelta | null {
	if (!from) return null;
	const percent = Math.round(((to - from) / from) * 100);
	if (percent === 0) return null;
	return { kind: 'percent', direction: percent < 0 ? 'down' : 'up', percent: Math.abs(percent) };
}

/** A conversation time for people: `18s`, `64s`, `9m 00s`. A value that is not a time reads `0s`. */
export function formatChatTime(ms: number): string {
	const seconds = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
	if (seconds < 90) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** `$0.120`, `$0.0153`: four decimals under a cent, so a small cost does not read as zero. */
export function formatChatCost(usd: number): string {
	return `$${usd.toFixed(usd < 0.01 ? 4 : 3)}`;
}

/** The fewest examples that a comparison needs. The backend refuses to run with none. */
export const MIN_EXAMPLES_TO_TRY = 1;

/** What the Quality tab shows under now: a note when there are too few examples to compare. */
export function improveSlotState(exampleCount: number): ImproveSlotState {
	return exampleCount < MIN_EXAMPLES_TO_TRY ? 'few' : 'none';
}

/** The numbers of one model on the examples. A cost or a time that is not measured is `null`. */
export interface ModelNumbers {
	reached: number;
	/** The graded runs. 0 means that the success rate is unknown. */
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

/**
 * How many more goals the model reached than the model of now. Cancelled runs do not count, so the
 * two models can have a different number of runs: then the rates decide, scaled to the runs of the
 * model. A different rate is never shown as no change.
 */
function goalsDiff(numbers: ModelNumbers, now: ModelNumbers): number {
	if (numbers.total === now.total) return numbers.reached - now.reached;
	const rate = (value: ModelNumbers) => value.reached / value.total;
	const rateDiff = rate(numbers) - rate(now);
	if (rateDiff === 0) return 0;
	const count = Math.max(1, Math.round(Math.abs(rateDiff) * numbers.total));
	return rateDiff > 0 ? count : -count;
}

const percentTone = (delta: LandingDelta): LandingTone =>
	delta.kind !== 'percent' ? 'same' : delta.direction === 'down' ? 'better' : 'worse';

/**
 * The cells of a model row. With `now`, each cell also says how it moved against the model of now:
 * more goals is better, lower cost and time are better.
 */
export function modelCells(numbers: ModelNumbers, now?: ModelNumbers): ModelCell[] {
	const goals: LandingValue = numbers.total
		? { goals: { reached: numbers.reached, total: numbers.total } }
		: { unknown: true };
	const cost: LandingValue =
		numbers.costUsd === null ? { unknown: true } : { usd: numbers.costUsd };
	const time: LandingValue =
		numbers.durationMs === null ? { unknown: true } : { ms: numbers.durationMs };
	if (!now) {
		return [
			{ id: 'goals', value: goals, delta: null, tone: 'same' },
			{ id: 'cost', value: cost, delta: null, tone: 'same' },
			{ id: 'time', value: time, delta: null, tone: 'same' },
		];
	}
	// An unknown rate on one side gives no change and no tone.
	const rated = numbers.total > 0 && now.total > 0;
	const diff = rated ? goalsDiff(numbers, now) : 0;
	const goalsDelta: LandingDelta | null = !rated
		? null
		: diff === 0
			? { kind: 'same' }
			: { kind: 'goals', direction: diff > 0 ? 'more' : 'fewer', count: Math.abs(diff) };
	// A change needs both values. Without one there is nothing to compare, so the cell shows none.
	const changeOf = (from: number | null, to: number | null): LandingDelta | null =>
		from === null || to === null ? null : (percentDelta(from, to) ?? { kind: 'same' as const });
	const costDelta = changeOf(now.costUsd, numbers.costUsd);
	const timeDelta = changeOf(now.durationMs, numbers.durationMs);
	return [
		{
			id: 'goals',
			value: goals,
			delta: goalsDelta,
			tone: diff === 0 ? 'same' : diff > 0 ? 'better' : 'worse',
		},
		{
			id: 'cost',
			value: cost,
			delta: costDelta,
			tone: costDelta ? percentTone(costDelta) : 'same',
		},
		{
			id: 'time',
			value: time,
			delta: timeDelta,
			tone: timeDelta ? percentTone(timeDelta) : 'same',
		},
	];
}

/**
 * The metrics each row wins: the most goals, the lowest cost, the shortest time. A metric has a
 * winner only when one row alone has the best value, so a tie names nobody.
 */
export function metricWinners(
	rows: Array<{ id: string; numbers: ModelNumbers }>,
): Record<string, LandingMetricId[]> {
	const winners: Record<string, LandingMetricId[]> = {};
	// A row with a value that is not measured does not race for that metric.
	const pick = (id: LandingMetricId, score: (numbers: ModelNumbers) => number | null) => {
		const scored = rows.flatMap((row) => {
			const value = score(row.numbers);
			return value === null ? [] : [{ id: row.id, value }];
		});
		if (scored.length < 2) return;
		const best = Math.max(...scored.map((row) => row.value));
		const top = scored.filter((row) => row.value === best);
		if (top.length !== 1) return;
		winners[top[0].id] = [...(winners[top[0].id] ?? []), id];
	};
	pick('goals', (numbers) => (numbers.total ? numbers.reached / numbers.total : null));
	pick('cost', (numbers) => (numbers.costUsd === null ? null : -numbers.costUsd));
	pick('time', (numbers) => (numbers.durationMs === null ? null : -numbers.durationMs));
	return winners;
}
