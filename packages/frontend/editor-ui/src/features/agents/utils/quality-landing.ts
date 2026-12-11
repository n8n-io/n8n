/**
 * The numbers of the Improve tab: one row for each model on the examples, and how each one moved
 * against the model of now. Pure, so the rules stay testable without the page.
 */
export type LandingMetricId = 'goals' | 'cost' | 'time';
export type LandingTone = 'better' | 'worse' | 'same';
/** What the Improve tab shows under now: a suggestion, a check that runs, or a short note. */
export type ImproveSlotState = 'suggestion' | 'checking' | 'few' | 'none';

/** A change in words, before i18n: a percent up or down, or a count of goals. */
export type LandingDelta =
	| { kind: 'percent'; direction: 'up' | 'down'; percent: number }
	| { kind: 'goals'; direction: 'more' | 'fewer'; count: number }
	| { kind: 'stopped'; count: number }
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

export function formatChatTime(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 90) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** `$0.120`, `$0.0153`: four decimals under a cent, so a small cost does not read as zero. */
export function formatChatCost(usd: number): string {
	return `$${usd.toFixed(usd < 0.01 ? 4 : 3)}`;
}

/** The fewest examples that a comparison needs. The backend refuses to run with none. */
export const MIN_EXAMPLES_TO_TRY = 1;

/** What the Improve tab shows under now: a note when there are too few examples to compare. */
export function improveSlotState(exampleCount: number): ImproveSlotState {
	return exampleCount < MIN_EXAMPLES_TO_TRY ? 'few' : 'none';
}

/** The numbers of one model on the examples. A cost or a time that is not measured is `null`. */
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

const percentTone = (delta: LandingDelta): LandingTone =>
	delta.kind !== 'percent' ? 'same' : delta.direction === 'down' ? 'better' : 'worse';

/**
 * The cells of a model row. With `now`, each cell also says how it moved against the model of now:
 * more goals is better, lower cost and time are better.
 */
export function modelCells(numbers: ModelNumbers, now?: ModelNumbers): ModelCell[] {
	const goals = { reached: numbers.reached, total: numbers.total };
	const cost: LandingValue =
		numbers.costUsd === null ? { unknown: true } : { usd: numbers.costUsd };
	const time: LandingValue =
		numbers.durationMs === null ? { unknown: true } : { ms: numbers.durationMs };
	if (!now) {
		return [
			{ id: 'goals', value: { goals }, delta: null, tone: 'same' },
			{ id: 'cost', value: cost, delta: null, tone: 'same' },
			{ id: 'time', value: time, delta: null, tone: 'same' },
		];
	}
	const diff = numbers.reached - now.reached;
	const goalsDelta: LandingDelta =
		diff === 0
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
			value: { goals },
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
	pick('goals', (numbers) => numbers.reached / (numbers.total || 1));
	pick('cost', (numbers) => (numbers.costUsd === null ? null : -numbers.costUsd));
	pick('time', (numbers) => (numbers.durationMs === null ? null : -numbers.durationMs));
	return winners;
}

/** What a switch does, as the two parts of its sentence: the goals, then the cost or the time. */
export type SwitchPart =
	| { kind: 'goals'; delta: LandingDelta }
	| { kind: 'cost' | 'time'; delta: LandingDelta };

/**
 * The two parts that sum up a switch. When the goals move, they lead and the cost follows. When
 * they hold, the cost (or the time, if the cost holds too) leads, and "same goals" follows.
 */
export function switchParts(cells: ModelCell[]): [SwitchPart, SwitchPart] | null {
	const byId = (id: LandingMetricId) => cells.find((cell) => cell.id === id)?.delta;
	const goals = byId('goals');
	const cost = byId('cost');
	const time = byId('time');
	if (!goals) return null;
	// The cost leads, unless it holds and the time moves. A value that is not measured has no change.
	const money: SwitchPart | null =
		cost && (cost.kind !== 'same' || !time || time.kind === 'same')
			? { kind: 'cost', delta: cost }
			: time
				? { kind: 'time', delta: time }
				: null;
	if (!money) return null;
	const goalsPart: SwitchPart = { kind: 'goals', delta: goals };
	return goals.kind === 'same' ? [money, goalsPart] : [goalsPart, money];
}
