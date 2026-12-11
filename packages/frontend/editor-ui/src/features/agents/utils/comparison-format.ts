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
