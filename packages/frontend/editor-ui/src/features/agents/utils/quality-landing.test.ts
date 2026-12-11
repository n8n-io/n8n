import { describe, expect, it } from 'vitest';

import {
	formatChatCost,
	formatChatTime,
	improveSlotState,
	metricWinners,
	modelCells,
	switchParts,
	type ModelNumbers,
} from './quality-landing';

const now: ModelNumbers = { reached: 4, total: 5, costUsd: 0.044, durationMs: 445_000 };

describe('modelCells', () => {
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

describe('switchParts', () => {
	it('leads with the cost when the goals hold', () => {
		const parts = switchParts(modelCells({ ...now, costUsd: 0.0084 }, now));
		expect(parts?.map((part) => part.kind)).toEqual(['cost', 'goals']);
	});

	it('leads with the goals when they move', () => {
		const parts = switchParts(modelCells({ ...now, reached: 5, costUsd: 0.061 }, now));
		expect(parts?.map((part) => part.kind)).toEqual(['goals', 'cost']);
	});

	it('names the time when the cost holds and the time moves', () => {
		const parts = switchParts(modelCells({ ...now, durationMs: 200_000 }, now));
		expect(parts?.map((part) => part.kind)).toEqual(['time', 'goals']);
	});

	it('names the time when the cost is unknown', () => {
		const parts = switchParts(modelCells({ ...now, costUsd: null, durationMs: 200_000 }, now));
		expect(parts?.map((part) => part.kind)).toEqual(['time', 'goals']);
	});

	it('has no sentence when neither the cost nor the time can be compared', () => {
		expect(switchParts(modelCells({ ...now, costUsd: null, durationMs: null }, now))).toBeNull();
	});

	it('has no sentence for a row without changes', () => {
		expect(switchParts(modelCells(now))).toBeNull();
	});
});

describe('formatters', () => {
	it('pads the seconds of a long time', () => {
		expect(formatChatTime(540_000)).toBe('9m 00s');
		expect(formatChatTime(64_000)).toBe('64s');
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
