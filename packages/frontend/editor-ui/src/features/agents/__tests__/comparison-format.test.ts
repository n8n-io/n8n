import type { ModelAggregate } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import {
	comparisonBlockMetrics,
	formatCostUsd,
	formatRate,
} from '@/features/agents/utils/comparison-format';

describe('comparison-format', () => {
	it.each([
		[0, '0%'],
		[1, '100%'],
		[5 / 6, '83.3%'],
		[0.4, '40%'],
	])('formats the rate %s as %s', (rate, text) => {
		expect(formatRate(rate)).toBe(text);
	});

	it.each([
		[0, '$0'],
		[0.00001, '<$0.0001'],
		[0.0123, '$0.0123'],
		[0.5, '$0.50'],
		[12.345, '$12.35'],
	])('formats the cost %s as %s', (cost, text) => {
		expect(formatCostUsd(cost)).toBe(text);
	});

	it('shows the time of a conversation as the Quality tab does', () => {
		const model = (meanLatencyMs: number) =>
			({
				achieved: 1,
				runs: 1,
				graded: 1,
				achievedRate: 1,
				meanCostUsd: null,
				meanLatencyMs,
			}) as ModelAggregate;
		const metrics = comparisonBlockMetrics(model(445_000), model(64_000), {
			reached: () => '',
			reachedCaption: '',
			perConversation: '',
			unknown: '?',
		});

		expect(metrics.find(({ id }) => id === 'time')).toMatchObject({
			now: '7m 25s',
			trying: '64s',
			better: 'trying',
		});
	});

	it('counts only the graded runs, and shows no zero for a model without one', () => {
		const model = (counts: Partial<ModelAggregate>) =>
			({ achievedRate: null, meanCostUsd: null, meanLatencyMs: null, ...counts }) as ModelAggregate;
		const metrics = comparisonBlockMetrics(
			model({ achieved: 2, runs: 5, graded: 3, achievedRate: 2 / 3 }),
			model({ achieved: 0, runs: 5, graded: 0 }),
			{
				reached: (achieved, runs) => `${achieved} of ${runs}`,
				reachedCaption: '',
				perConversation: '',
				unknown: '?',
			},
		);

		expect(metrics.find(({ id }) => id === 'reached')).toMatchObject({
			now: '2 of 3',
			trying: '?',
		});
	});
});
