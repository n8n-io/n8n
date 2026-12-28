import type { ModelAggregate } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import {
	aggregateNumbers,
	formatChatCost,
	formatChatTime,
	improveSlotState,
	parseImproveDemo,
	metricWinners,
	modelCells,
	type ModelNumbers,
} from './improve-landing';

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

	it('marks a higher cost as worse', () => {
		const [, cost] = modelCells({ ...now, costUsd: 0.061 }, now);
		expect(cost).toMatchObject({ delta: { direction: 'up', percent: 39 }, tone: 'worse' });
	});

	it('compares the goal rate in percentage points when the rows have a different number of runs', () => {
		const [goals] = modelCells({ reached: 10, total: 10, costUsd: 0.044, durationMs: 1 }, now);
		expect(goals).toMatchObject({
			delta: { kind: 'points', direction: 'up', points: 20 },
			tone: 'better',
		});
	});

	it('shows no goals change when a row has no graded run', () => {
		const [goals] = modelCells({ reached: 0, total: 0, costUsd: 0.044, durationMs: 1 }, now);
		expect(goals).toMatchObject({ delta: null, tone: 'same' });
		const [fromUngraded] = modelCells(now, { ...now, reached: 0, total: 0 });
		expect(fromUngraded).toMatchObject({ delta: null, tone: 'same' });
	});

	it('shows no change for a cost or a time that is not known', () => {
		const [, cost, time] = modelCells({ ...now, costUsd: null }, { ...now, durationMs: null });
		expect(cost).toMatchObject({ value: { usd: null }, delta: null, tone: 'same' });
		expect(time).toMatchObject({ delta: null, tone: 'same' });
	});
});

describe('metricWinners', () => {
	it('gives the goals to nobody among rows without a graded run', () => {
		expect(
			metricWinners([
				{ id: 'now', numbers: { ...now, reached: 0, total: 0 } },
				{ id: 'mini', numbers: { reached: 0, total: 0, costUsd: null, durationMs: null } },
			]),
		).toEqual({});
	});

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
		expect(
			metricWinners([
				{ id: 'now', numbers: now },
				{ id: 'twin', numbers: { ...now } },
			]),
		).toEqual({});
		expect(metricWinners([{ id: 'now', numbers: now }])).toEqual({});
	});

	it('leaves a row with an unknown value out of that metric', () => {
		expect(
			metricWinners([
				{ id: 'now', numbers: now },
				{ id: 'other', numbers: { ...now, costUsd: null } },
			]),
		).toEqual({});
	});
});

describe('improveSlotState', () => {
	it('shows the state of each demo', () => {
		expect(improveSlotState('suggestion')).toBe('suggestion');
		expect(improveSlotState('good')).toBe('none');
		expect(improveSlotState('few-examples')).toBe('few');
	});

	it('shows no note and no suggestion with real data', () => {
		expect(improveSlotState(null)).toBe('neutral');
	});
});

describe('parseImproveDemo', () => {
	it('reads only the known demos', () => {
		expect(parseImproveDemo('suggestion')).toBe('suggestion');
		expect(parseImproveDemo('good')).toBe('good');
		expect(parseImproveDemo('few-examples')).toBe('few-examples');
		expect(parseImproveDemo(undefined)).toBeNull();
		expect(parseImproveDemo('other')).toBeNull();
		expect(parseImproveDemo(['good'])).toBeNull();
	});
});

describe('aggregateNumbers', () => {
	it('counts only the graded runs for the goals', () => {
		const aggregate = {
			achieved: 3,
			notAchieved: 1,
			inconclusive: 2,
			failed: 1,
			meanCostUsd: 0.01,
			meanLatencyMs: 1200,
		} as ModelAggregate;
		expect(aggregateNumbers(aggregate)).toEqual({
			reached: 3,
			total: 4,
			costUsd: 0.01,
			durationMs: 1200,
		});
	});
});

describe('formatting', () => {
	it('shows a small cost with four decimals', () => {
		expect(formatChatCost(0.0084)).toBe('$0.0084');
		expect(formatChatCost(0.12)).toBe('$0.120');
	});

	it('shows a time in seconds, then in minutes', () => {
		expect(formatChatTime(45_000)).toBe('45s');
		expect(formatChatTime(445_000)).toBe('7m 25s');
	});
});
