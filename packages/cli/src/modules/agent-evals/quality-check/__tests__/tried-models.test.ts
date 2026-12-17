import type { ComparisonRow } from '../../repositories/model-comparison.repository';
import { pickTriedModels } from '../tried-models';

const NOW = { model: 'openai/gpt-4o-mini', credential: 'c1' };
const OLD = { model: 'openai/gpt-3.5', credential: 'c1' };
const A = { model: 'openai/gpt-4o', credential: 'c1' };
const B = { model: 'anthropic/claude-sonnet-4', credential: 'c2' };

let clock = 0;
const comparison = (overrides: Partial<ComparisonRow>) =>
	({
		id: `cmp-${clock}`,
		status: 'completed',
		trigger: 'manual',
		baseline: NOW,
		models: [A],
		repeats: 1,
		createdAt: new Date(++clock * 1000),
		...overrides,
	}) as ComparisonRow;

describe('pickTriedModels', () => {
	it('keeps one model for each candidate, from the completed one-model comparisons of now', () => {
		const result = pickTriedModels(
			[
				comparison({ models: [A], repeats: 1 }),
				comparison({ models: [B], repeats: 2 }),
				comparison({ models: [A], repeats: 1 }),
			],
			'openai/gpt-4o-mini@c1',
		);

		expect(result.models).toEqual([A, B]);
		expect(result.repeats).toBe(2);
	});

	it('leaves out comparisons that did not complete, manual ones with more models, or another baseline', () => {
		const result = pickTriedModels(
			[
				comparison({ models: [A], status: 'failed' }),
				comparison({ models: [A, B] }),
				comparison({ models: [B], baseline: OLD }),
			],
			'openai/gpt-4o-mini@c1',
		);

		expect(result.models).toEqual([]);
	});

	it('counts each model of a completed scheduled check', () => {
		const result = pickTriedModels(
			[comparison({ trigger: 'schedule', models: [A, B], repeats: 2 })],
			'openai/gpt-4o-mini@c1',
		);

		expect(result).toEqual({ models: [A, B], repeats: 2 });
	});

	it('leaves out a scheduled check that did not complete', () => {
		const result = pickTriedModels(
			[comparison({ trigger: 'schedule', models: [A, B], status: 'failed' })],
			'openai/gpt-4o-mini@c1',
		);

		expect(result.models).toEqual([]);
	});
});
