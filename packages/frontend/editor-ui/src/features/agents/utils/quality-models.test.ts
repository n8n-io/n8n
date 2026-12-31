import type { ModelComparisonSummary } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import type { AgentModelOption } from '@/features/agents/model-providers';

import {
	combinePhases,
	numbersOf,
	parseModelKey,
	pickTriedComparisons,
	rowTile,
	tryKeyFor,
	tryModelsByProvider,
} from './quality-models';

const NOW_KEY = 'openai/gpt-4o@c1';

const summary = (
	id: string,
	createdAt: string,
	modelKeys: string[],
	baselineModelKey = NOW_KEY,
	overrides: Partial<ModelComparisonSummary> = {},
): ModelComparisonSummary => ({
	id,
	status: 'completed',
	trigger: 'manual',
	createdAt,
	baselineModelKey,
	modelKeys,
	modelKeysWithRuns: modelKeys,
	replaying: false,
	repeats: 1,
	totalRuns: 4,
	finishedRuns: 4,
	...overrides,
});

const option = (model: string, overrides: Partial<AgentModelOption['metadata']> = {}) =>
	({
		provider: 'openai',
		model,
		name: model,
		metadata: { functionCalling: true, available: true, ...overrides },
	}) as AgentModelOption;

describe('parseModelKey', () => {
	it('splits the model from the credential at the last @', () => {
		expect(parseModelKey('openai/gpt-4o@c1')).toEqual({ model: 'openai/gpt-4o', credential: 'c1' });
	});

	it.each(['openai/gpt-4o', 'openai/gpt-4o@', '@c1'])('gives null for %s', (key) => {
		expect(parseModelKey(key)).toBeNull();
	});
});

describe('numbersOf', () => {
	const base = { runs: 4, achieved: 3, graded: 4, meanCostUsd: 0.12, meanLatencyMs: 5000 };

	it('maps the achieved and finished runs and the means', () => {
		expect(numbersOf(base)).toEqual({ reached: 3, total: 4, costUsd: 0.12, durationMs: 5000 });
	});

	it('gives null when no run finished', () => {
		const aggregate = { ...base, runs: 0, achieved: 0, graded: 0 };
		expect(numbersOf({ ...aggregate, meanCostUsd: null, meanLatencyMs: null })).toBeNull();
	});

	it('keeps a row without numbers to show when all runs failed in setup', () => {
		const aggregate = { ...base, achieved: 0, graded: 0 };
		expect(numbersOf({ ...aggregate, meanCostUsd: null, meanLatencyMs: null })).toEqual({
			reached: 0,
			total: 0,
			costUsd: null,
			durationMs: null,
		});
	});

	it('keeps the cost and the time when all runs are inconclusive', () => {
		expect(numbersOf({ ...base, achieved: 0, graded: 0 })).toEqual({
			reached: 0,
			total: 0,
			costUsd: 0.12,
			durationMs: 5000,
		});
	});

	it('counts only the graded runs of a mix', () => {
		expect(numbersOf({ ...base, achieved: 1, graded: 2 })).toMatchObject({ reached: 1, total: 2 });
	});

	it.each([
		['an unknown cost', { meanCostUsd: null }, { costUsd: null }],
		['an unknown time', { meanLatencyMs: null }, { durationMs: null }],
	])('keeps the goals and says %s, never a made-up zero', (_name, patch, expected) => {
		expect(numbersOf({ ...base, ...patch })).toEqual({
			reached: 3,
			total: 4,
			costUsd: 0.12,
			durationMs: 5000,
			...expected,
		});
	});
});

describe('pickTriedComparisons', () => {
	it('keeps the newest comparison of each model, newest first', () => {
		const picked = pickTriedComparisons(
			[
				summary('old-a', '2026-12-01T10:00:00Z', ['anthropic/a@c2']),
				summary('b', '2026-12-03T10:00:00Z', ['google/b@c3']),
				summary('new-a', '2026-12-02T10:00:00Z', ['anthropic/a@c2']),
			],
			NOW_KEY,
		);

		expect(picked.map(({ summary: { id }, modelKey }) => [id, modelKey])).toEqual([
			['b', 'google/b@c3'],
			['new-a', 'anthropic/a@c2'],
		]);
	});

	it('leaves out comparisons of another baseline and comparisons of several candidates', () => {
		const picked = pickTriedComparisons(
			[
				summary('other-baseline', '2026-12-02T10:00:00Z', ['anthropic/a@c2'], 'openai/gpt-4@c1'),
				summary('many', '2026-12-02T11:00:00Z', ['anthropic/a@c2', 'google/b@c3']),
				summary('none', '2026-12-02T12:00:00Z', []),
				summary('single', '2026-12-02T13:00:00Z', ['anthropic/a@c2']),
			],
			NOW_KEY,
		);

		expect(picked.map(({ summary: { id } }) => id)).toEqual(['single']);
	});

	it('gives a row for each model of a completed scheduled check', () => {
		const picked = pickTriedComparisons(
			[
				summary('check', '2026-12-02T10:00:00Z', ['anthropic/a@c2', 'google/b@c3'], NOW_KEY, {
					trigger: 'schedule',
				}),
			],
			NOW_KEY,
		);

		expect(picked.map(({ summary: { id }, modelKey }) => [id, modelKey])).toEqual([
			['check', 'anthropic/a@c2'],
			['check', 'google/b@c3'],
		]);
	});

	it('keeps the rows of a scheduled check while a user replays it', () => {
		const picked = pickTriedComparisons(
			[
				summary('check', '2026-12-02T10:00:00Z', ['anthropic/a@c2'], NOW_KEY, {
					trigger: 'schedule',
					status: 'running',
					replaying: true,
				}),
			],
			NOW_KEY,
		);

		expect(picked.map(({ summary: { id } }) => id)).toEqual(['check']);
	});

	it('keeps the older result of a model that a cap-stopped check did not run', () => {
		const picked = pickTriedComparisons(
			[
				summary('manual-b', '2026-12-01T10:00:00Z', ['google/b@c3']),
				summary('check', '2026-12-02T10:00:00Z', ['anthropic/a@c2', 'google/b@c3'], NOW_KEY, {
					trigger: 'schedule',
					modelKeysWithRuns: ['anthropic/a@c2'],
				}),
			],
			NOW_KEY,
		);

		expect(picked.map(({ summary: { id }, modelKey }) => [id, modelKey])).toEqual([
			['check', 'anthropic/a@c2'],
			['manual-b', 'google/b@c3'],
		]);
	});

	it('keeps a newer manual result of a model over an older scheduled check', () => {
		const picked = pickTriedComparisons(
			[
				summary('check', '2026-12-02T10:00:00Z', ['anthropic/a@c2', 'google/b@c3'], NOW_KEY, {
					trigger: 'schedule',
				}),
				summary('manual-a', '2026-12-03T10:00:00Z', ['anthropic/a@c2']),
			],
			NOW_KEY,
		);

		expect(picked.map(({ summary: { id }, modelKey }) => [id, modelKey])).toEqual([
			['manual-a', 'anthropic/a@c2'],
			['check', 'google/b@c3'],
		]);
	});

	it('keeps the rows of before while a scheduled check runs or after it failed', () => {
		const picked = pickTriedComparisons(
			[
				summary('manual-a', '2026-12-01T10:00:00Z', ['anthropic/a@c2']),
				summary('running', '2026-12-02T10:00:00Z', ['anthropic/a@c2'], NOW_KEY, {
					trigger: 'schedule',
					status: 'running',
				}),
				summary('failed', '2026-12-03T10:00:00Z', ['anthropic/a@c2'], NOW_KEY, {
					trigger: 'schedule',
					status: 'failed',
				}),
			],
			NOW_KEY,
		);

		expect(picked.map(({ summary: { id } }) => id)).toEqual(['manual-a']);
	});

	it('gives no row while the agent has no model', () => {
		expect(
			pickTriedComparisons([summary('a', '2026-12-02T10:00:00Z', ['anthropic/a@c2'])], undefined),
		).toEqual([]);
	});
});

describe('tryModelsByProvider', () => {
	const offers = { openai: { models: [option('gpt-4o'), option('gpt-5-mini')] } };
	const names = (result: ReturnType<typeof tryModelsByProvider>) =>
		(result.openai?.models ?? []).map(({ model }) => model);

	it('keeps the models of the providers that have a credential', () => {
		expect(names(tryModelsByProvider(offers, { openai: 'c1' }, new Set()))).toEqual([
			'gpt-4o',
			'gpt-5-mini',
		]);
	});

	it('leaves out a provider without a credential', () => {
		expect(tryModelsByProvider(offers, { anthropic: 'c2' }, new Set())).toEqual({});
		expect(tryModelsByProvider(offers, null, new Set())).toEqual({});
	});

	it('leaves out a model that is not available, that cannot call tools, or that has a row', () => {
		const result = tryModelsByProvider(
			{
				openai: {
					models: [
						option('gpt-4o'),
						option('gone', { available: false }),
						option('no-tools', { functionCalling: false }),
						option('gpt-5-mini'),
					],
				},
			},
			{ openai: 'c1' },
			new Set(['openai/gpt-4o@c1']),
		);

		expect(names(result)).toEqual(['gpt-5-mini']);
	});

	it('leaves out a provider that has no model left to try', () => {
		const result = tryModelsByProvider(
			{ openai: { models: [option('gpt-4o')] } },
			{ openai: 'c1' },
			new Set(['openai/gpt-4o@c1']),
		);

		expect(result).toEqual({});
	});
});

describe('tryKeyFor', () => {
	it('names the model with the credential of its provider', () => {
		expect(tryKeyFor('openai', 'gpt-4o', { openai: 'c1' })).toBe('openai/gpt-4o@c1');
	});

	it('gives no key without a credential', () => {
		expect(tryKeyFor('openai', 'gpt-4o', { anthropic: 'c2' })).toBeNull();
		expect(tryKeyFor('openai', 'gpt-4o', null)).toBeNull();
	});
});

describe('combinePhases', () => {
	it.each([
		[[], 'queued'],
		[['queued', 'queued'], 'queued'],
		[['queued', 'ended'], 'running'],
		[['running', 'done'], 'running'],
		[['done', 'checking'], 'checking'],
		[['done', 'ended'], 'done'],
		[['ended', 'ended'], 'ended'],
	] as const)('combines %j into %s', (phases, expected) => {
		expect(combinePhases([...phases])).toBe(expected);
	});
});

describe('rowTile', () => {
	const line = (role: 'user' | 'agent', id: string, text: string) =>
		({ id, role, kind: role === 'user' ? 'user' : 'agent', text }) as const;

	it('makes one lane for each example from the agent line, with the id and title of the example', () => {
		const tile = rowTile([
			{
				id: 'thread-a',
				title: 'Where is my order?',
				phase: 'running',
				lines: [
					line('user', 'user', 'Where is my order?'),
					line('agent', 'openai/a@c1', 'Looking'),
				],
				focusLineId: 'openai/a@c1',
				startedAt: 2000,
			},
			{
				id: 'thread-b',
				title: 'Cancel it',
				phase: 'queued',
				lines: [line('agent', 'openai/a@c1', 'Waiting')],
				focusLineId: undefined,
				startedAt: 1000,
			},
		]);

		expect(tile.lines).toEqual([
			{ ...line('agent', 'thread-a', 'Looking'), label: 'Where is my order?' },
			{ ...line('agent', 'thread-b', 'Waiting'), label: 'Cancel it' },
		]);
		expect(tile.phase).toBe('running');
		expect(tile.focusLineId).toBe('thread-a');
		expect(tile.startedAt).toBe(1000);
	});

	it('gives each model its own line in an example of several models, with the model in the label', () => {
		const tile = rowTile([
			{
				id: 'thread-a',
				title: 'Where is my order?',
				phase: 'running',
				lines: [
					{ ...line('agent', 'openai/a@c1', 'Looking'), label: 'openai/a' },
					{ ...line('agent', 'openai/b@c1', 'Waiting'), label: 'openai/b' },
				],
				focusLineId: 'openai/b@c1',
				startedAt: 1000,
			},
		]);

		expect(tile.lines.map(({ id, label }) => ({ id, label }))).toEqual([
			{ id: 'thread-a:openai/a@c1', label: 'Where is my order? · openai/a' },
			{ id: 'thread-a:openai/b@c1', label: 'Where is my order? · openai/b' },
		]);
		expect(tile.focusLineId).toBe('thread-a:openai/b@c1');
	});

	it('has no focus and no start time before any example started', () => {
		const tile = rowTile([
			{
				id: 'thread-a',
				title: 'A',
				phase: 'queued',
				lines: [line('agent', 'k', 'Waiting')],
				focusLineId: undefined,
				startedAt: undefined,
			},
		]);

		expect(tile.focusLineId).toBeUndefined();
		expect(tile.startedAt).toBeUndefined();
	});
});
