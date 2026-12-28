import type { BaseTextKey } from '@n8n/i18n';

const tokenFormatter = new Intl.NumberFormat('en-US');

/** `0.4` is `40%`. One decimal at most. */
export const formatRate = (rate: number): string => `${Math.round(rate * 1000) / 10}%`;

/** A small cost keeps four decimals, as the session usage does. A cost below the precision is `<$0.0001`. */
export function formatCostUsd(usd: number): string {
	if (usd === 0) return '$0';
	if (usd < 0.0001) return '<$0.0001';
	return `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;
}

export const formatLatency = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

export const formatTokens = (tokens: number): string => tokenFormatter.format(Math.round(tokens));

/** A change as a percent, with its sign: `+25%`, `-62%`, `0%`. */
export function formatSignedPercent(percent: number): string {
	const rounded = Math.round(percent);
	return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

/** A change of a rate, as `0.4` to `0.52`, in whole percentage points: `12`. */
export const rateChangeToPoints = (change: number): number => Math.round(change * 100);

interface BaseTextOnly {
	baseText: (key: BaseTextKey, options?: { interpolate?: Record<string, string> }) => string;
}

/**
 * A change of the goal rate in percentage points, with its sign: `+12 pts`, `−5 pts`, `same`. A
 * rate does not change by a percent of itself, so it never shows as `%`.
 */
export function formatPointsChange(i18n: BaseTextOnly, points: number): string {
	if (points === 0) return i18n.baseText('agentImprove.delta.same');
	return i18n.baseText(
		points > 0 ? 'agentImprove.delta.pointsUp' : 'agentImprove.delta.pointsDown',
		{
			interpolate: { points: String(Math.abs(points)) },
		},
	);
}

export type DeltaTone = 'better' | 'worse' | 'neutral';

/** Whether a change is good news. A change that is not known, or is zero, is neutral. */
export function deltaTone(
	direction: 'higherIsBetter' | 'lowerIsBetter',
	change: number | null,
): DeltaTone {
	if (change === null || change === 0) return 'neutral';
	const increased = change > 0;
	return increased === (direction === 'higherIsBetter') ? 'better' : 'worse';
}
