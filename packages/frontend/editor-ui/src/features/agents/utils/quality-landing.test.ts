import { describe, expect, it } from 'vitest';

import {
	formatChatCost,
	formatChatTime,
	improveSlotState,
	metricWinners,
	modelCells,
	type ModelNumbers,
} from './quality-landing';

const now: ModelNumbers = { reached: 4, total: 5, costUsd: 0.044, durationMs: 445_000 };

describe('modelCells', () => {
	it('compares the goals by rate when the models have a different number of runs', () => {
		// 4 of 5 against 4 of 4: the same count, but a higher rate.
		const [goals] = modelCells({ ...now, reached: 4, total: 4 }, now);
		expect(goals.delta).toEqual({ kind: 'goals', direction: 'more', count: 1 });
		expect(goals.tone).toBe('better');

		// 2 of 4 against 4 of 5: the rate is lower by 30 points.
		const [fewer] = modelCells({ ...now, reached: 2, total: 4 }, now);
		expect(fewer.delta).toEqual({ kind: 'goals', direction: 'fewer', count: 1 });
		expect(fewer.tone).toBe('worse');

		// 8 of 10 against 4 of 5: the same rate.
		const [same] = modelCells({ ...now, reached: 8, total: 10 }, now);
		expect(same.delta).toEqual({ kind: 'same' });
	});

	it('shows no change on a row without a model to compare with', () => {
		const cells = modelCells(now);
		expect(cells.map((cell) => cell.delta)).toEqual([null, null, null]);
		expect(cells[1].value).toEqual({ usd: 0.044 });
	});

	it('marks fewer goals as worse, and lower cost and time as better', () => {
		const [goals, cost, time] = modelCells(
			{ reached: 3, total: 5, costUsd: 0.0084, durationMs: 258_000 },
			now,
		);
		expect(goals.delta).toEqual({ kind: 'goals', direction: 'fewer', count: 1 });
		expect(goals.tone).toBe('worse');
		expect(cost.delta).toEqual({ kind: 'percent', direction: 'down', percent: 81 });
		expect(cost.tone).toBe('better');
		expect(time.tone).toBe('better');
	});

	it('calls a change that rounds to 0% the same', () => {
		const [goals, cost] = modelCells({ ...now, costUsd: 0.04401 }, now);
		expect(goals).toMatchObject({ delta: { kind: 'same' }, tone: 'same' });
		expect(cost).toMatchObject({ delta: { kind: 'same' }, tone: 'same' });
	});

	it('shows an unknown cost or time as unknown, with no change, and keeps the other cells', () => {
		const [goals, cost, time] = modelCells(
			{ reached: 4, total: 5, costUsd: null, durationMs: 258_000 },
			now,
		);
		expect(cost).toEqual({ id: 'cost', value: { unknown: true }, delta: null, tone: 'same' });
		expect(goals.delta).toEqual({ kind: 'same' });
		expect(time.delta).toMatchObject({ kind: 'percent', direction: 'down' });

		const [, , unknownTime] = modelCells({ ...now, durationMs: null }, now);
		expect(unknownTime).toEqual({
			id: 'time',
			value: { unknown: true },
			delta: null,
			tone: 'same',
		});
	});

	it('shows no change when the model of now has an unknown value', () => {
		const [, cost] = modelCells(now, { ...now, costUsd: null });
		expect(cost).toMatchObject({ value: { usd: 0.044 }, delta: null, tone: 'same' });
	});

	it('marks a higher cost as worse', () => {
		const [, cost] = modelCells({ ...now, costUsd: 0.061 }, now);
		expect(cost).toMatchObject({ delta: { direction: 'up', percent: 39 }, tone: 'worse' });
	});
});

describe('metricWinners', () => {
	it('gives each metric to the one row with the best value', () => {
		expect(
			metricWinners([
				{ id: 'now', numbers: now },
				{ id: 'mini', numbers: { reached: 4, total: 5, costUsd: 0.0084, durationMs: 258_000 } },
				{ id: 'sonnet', numbers: { reached: 5, total: 5, costUsd: 0.061, durationMs: 470_000 } },
			]),
		).toEqual({ mini: ['cost', 'time'], sonnet: ['goals'] });
	});

	it('names nobody on a tie, or with one row', () => {
		const twin = { id: 'twin', numbers: { ...now } };
		expect(metricWinners([{ id: 'now', numbers: now }, twin])).toEqual({});
		expect(metricWinners([{ id: 'now', numbers: now }])).toEqual({});
	});

	it('leaves a row with an unknown cost out of the cost race, not out of the others', () => {
		const winners = metricWinners([
			{ id: 'now', numbers: now },
			{ id: 'free', numbers: { reached: 5, total: 5, costUsd: null, durationMs: 100_000 } },
		]);
		expect(winners.free).toEqual(['goals', 'time']);
	});

	it('compares goals as a share of the examples', () => {
		const winners = metricWinners([
			{ id: 'now', numbers: now },
			{ id: 'few', numbers: { ...now, reached: 2, total: 2 } },
		]);
		expect(winners.few).toEqual(['goals']);
	});
});

describe('formatters', () => {
	it('pads the seconds of a long time', () => {
		expect(formatChatTime(540_000)).toBe('9m 00s');
		expect(formatChatTime(64_000)).toBe('64s');
	});

	it('reads a time that is not a number or below zero as no time', () => {
		expect(formatChatTime(Number.NaN)).toBe('0s');
		expect(formatChatTime(-5_000)).toBe('0s');
	});

	it('keeps four decimals under a cent', () => {
		expect(formatChatCost(0.12)).toBe('$0.120');
		expect(formatChatCost(0.0089)).toBe('$0.0089');
	});
});

describe('improveSlotState', () => {
	it('says there are too few examples when there are none', () => {
		expect(improveSlotState(0)).toBe('few');
	});

	it('has nothing to say once there is an example', () => {
		expect(improveSlotState(1)).toBe('none');
		expect(improveSlotState(12)).toBe('none');
	});
});

describe('an unknown success rate', () => {
	const ungraded: ModelNumbers = { reached: 0, total: 0, costUsd: 0.01, durationMs: 1000 };
	const failedAll: ModelNumbers = { reached: 0, total: 5, costUsd: 0.05, durationMs: 500_000 };

	it('shows unknown with no change, and keeps the cost and the time', () => {
		const [goals, cost, time] = modelCells(ungraded, now);

		expect(goals).toEqual({ id: 'goals', value: { unknown: true }, delta: null, tone: 'same' });
		expect(cost.value).toEqual({ usd: 0.01 });
		expect(time.value).toEqual({ ms: 1000 });
	});

	it('gives no goals change against an unknown rate of now', () => {
		const [goals] = modelCells(failedAll, ungraded);

		expect(goals).toMatchObject({ delta: null, tone: 'same' });
	});

	it('does not race for the goals, not even against a rate of zero', () => {
		const winners = metricWinners([
			{ id: 'zero', numbers: failedAll },
			{ id: 'ungraded', numbers: ungraded },
		]);

		expect(winners.zero).toBeUndefined();
		expect(winners.ungraded).toEqual(['cost', 'time']);
	});
});
