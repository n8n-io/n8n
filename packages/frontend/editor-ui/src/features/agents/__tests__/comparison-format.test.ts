import type { ModelAggregate } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import {
	comparisonVerdict,
	costRise,
	historyResult,
	isBetter,
	isSlightRise,
	deltaTone,
	formatCostUsd,
	formatLatency,
	formatRate,
	formatSignedPercent,
	formatTokens,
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

	it.each([
		[0, '0.0s'],
		[2500, '2.5s'],
		[61_000, '61.0s'],
	])('formats the latency %s ms as %s', (ms, text) => {
		expect(formatLatency(ms)).toBe(text);
	});

	it('formats the token count with a thousands separator', () => {
		expect(formatTokens(1234.4)).toBe('1,234');
		expect(formatTokens(80)).toBe('80');
	});

	it.each([
		[25, '+25%'],
		[-62.4, '-62%'],
		[0, '0%'],
	])('formats the change %s as %s', (percent, text) => {
		expect(formatSignedPercent(percent)).toBe(text);
	});

	it.each([
		['higherIsBetter', 0.1, 'better'],
		['higherIsBetter', -0.1, 'worse'],
		['lowerIsBetter', -5, 'better'],
		['lowerIsBetter', 5, 'worse'],
		['lowerIsBetter', 0, 'neutral'],
		['higherIsBetter', null, 'neutral'],
	] as const)('rates a change of a value where %s (%s) as %s', (direction, change, tone) => {
		expect(deltaTone(direction, change)).toBe(tone);
	});

	describe('comparisonVerdict', () => {
		const model = (overrides: Partial<ModelAggregate>): ModelAggregate =>
			({
				achieved: 2,
				meanCostUsd: 0.05,
				meanLatencyMs: 60_000,
				...overrides,
			}) as ModelAggregate;

		const verdict = (overrides: Partial<ModelAggregate>) =>
			comparisonVerdict(model({}), model(overrides));

		it('calls more goals better, whatever the cost', () => {
			const value = verdict({ achieved: 3, meanCostUsd: 1 });
			expect(value).toEqual({ kind: 'moreGoals', count: 1 });
			expect(isBetter(value)).toBe(true);
			expect(historyResult(value)).toBe('higherGoals');
		});

		it('calls the same goals for less cost better, as lower cost', () => {
			const value = verdict({ meanCostUsd: 0.01 });
			expect(isBetter(value)).toBe(true);
			expect(historyResult(value)).toBe('lowerCost');
		});

		it('keeps the higher cost of a faster model, and still calls it better', () => {
			const value = verdict({ meanCostUsd: 0.051, meanLatencyMs: 30_000 });
			expect(value).toEqual({
				kind: 'sameGoals',
				cheaper: false,
				costlier: true,
				faster: true,
				slower: false,
			});
			expect(isBetter(value)).toBe(true);
			expect(historyResult(value)).toBe('faster');
			expect(isSlightRise(costRise(model({}), model({ meanCostUsd: 0.051 })))).toBe(true);
			expect(isSlightRise(costRise(model({}), model({ meanCostUsd: 0.09 })))).toBe(false);
		});

		it('counts the goals that the tried model missed', () => {
			const value = verdict({ achieved: 1, meanCostUsd: 0.01 });
			expect(value).toEqual({ kind: 'missed', count: 1 });
			expect(isBetter(value)).toBe(false);
			expect(historyResult(value)).toBe('lowerGoals');
		});

		it('sees no gain for the same goals at a higher cost and the same time', () => {
			const value = verdict({ meanCostUsd: 0.09 });
			expect(isBetter(value)).toBe(false);
			expect(historyResult(value)).toBe('noChange');
		});

		it('says "No change" only when nothing differs', () => {
			expect(historyResult(verdict({}))).toBe('noChange');
		});
	});
});
