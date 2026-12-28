import { describe, expect, it } from 'vitest';

import {
	deltaTone,
	formatCostUsd,
	formatLatency,
	formatPointsChange,
	formatRate,
	formatSignedPercent,
	formatTokens,
	rateChangeToPoints,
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

	it('formats a change of a rate in percentage points, as the landing does', () => {
		const i18n = {
			baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
				`${key}${options?.interpolate ? JSON.stringify(options.interpolate) : ''}`,
		};
		expect(rateChangeToPoints(0.1)).toBe(10);
		expect(rateChangeToPoints(-0.054)).toBe(-5);
		expect(formatPointsChange(i18n, 10)).toBe('agentImprove.delta.pointsUp{"points":"10"}');
		expect(formatPointsChange(i18n, -5)).toBe('agentImprove.delta.pointsDown{"points":"5"}');
		expect(formatPointsChange(i18n, 0)).toBe('agentImprove.delta.same');
	});
});
