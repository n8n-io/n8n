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

/** The numbers of one model on the examples. */
export interface ModelNumbers {
	reached: number;
	total: number;
	costUsd: number;
	durationMs: number;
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
	if (!now) {
		return [
			{ id: 'goals', value: { goals }, delta: null, tone: 'same' },
			{ id: 'cost', value: { usd: numbers.costUsd }, delta: null, tone: 'same' },
			{ id: 'time', value: { ms: numbers.durationMs }, delta: null, tone: 'same' },
		];
	}
	const diff = numbers.reached - now.reached;
	const goalsDelta: LandingDelta =
		diff === 0
			? { kind: 'same' }
			: { kind: 'goals', direction: diff > 0 ? 'more' : 'fewer', count: Math.abs(diff) };
	const cost = percentDelta(now.costUsd, numbers.costUsd) ?? { kind: 'same' as const };
	const time = percentDelta(now.durationMs, numbers.durationMs) ?? { kind: 'same' as const };
	return [
		{
			id: 'goals',
			value: { goals },
			delta: goalsDelta,
			tone: diff === 0 ? 'same' : diff > 0 ? 'better' : 'worse',
		},
		{ id: 'cost', value: { usd: numbers.costUsd }, delta: cost, tone: percentTone(cost) },
		{ id: 'time', value: { ms: numbers.durationMs }, delta: time, tone: percentTone(time) },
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
	const pick = (id: LandingMetricId, score: (numbers: ModelNumbers) => number) => {
		if (rows.length < 2) return;
		const best = Math.max(...rows.map((row) => score(row.numbers)));
		const top = rows.filter((row) => score(row.numbers) === best);
		if (top.length !== 1) return;
		winners[top[0].id] = [...(winners[top[0].id] ?? []), id];
	};
	pick('goals', (numbers) => numbers.reached / (numbers.total || 1));
	pick('cost', (numbers) => -numbers.costUsd);
	pick('time', (numbers) => -numbers.durationMs);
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
	if (!goals || !cost || !time) return null;
	const money: SwitchPart =
		cost.kind === 'same' && time.kind !== 'same'
			? { kind: 'time', delta: time }
			: { kind: 'cost', delta: cost };
	const goalsPart: SwitchPart = { kind: 'goals', delta: goals };
	return goals.kind === 'same' ? [money, goalsPart] : [goalsPart, money];
}
