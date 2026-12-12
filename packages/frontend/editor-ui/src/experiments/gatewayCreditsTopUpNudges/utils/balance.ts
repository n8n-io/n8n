/**
 * Balance in USD below which the nudges call the balance low. A fixed amount, so
 * that a nudge does not need the usage history to decide.
 */
export const LOW_BALANCE_THRESHOLD = 0.5;

export type BalanceLevel = 'ok' | 'low' | 'empty';

/** Undefined while the wallet is not loaded. */
export function getBalanceLevel(balance: number | undefined): BalanceLevel | undefined {
	if (balance === undefined) return undefined;
	if (balance <= 0) return 'empty';
	return balance < LOW_BALANCE_THRESHOLD ? 'low' : 'ok';
}

/** An unknown amount shows as $0.00. */
export function formatUsd(amount: number | undefined): string {
	const clamped = Math.max(amount ?? 0, 0);
	// A cheap run costs a fraction of a cent, which two decimals would show as $0.00.
	if (clamped > 0 && clamped < 0.001) return '<$0.001';
	const decimals = clamped > 0 && clamped < 0.01 ? 3 : 2;
	// Round down, so a balance below $0.50 never shows as $0.50. toPrecision removes
	// float error first: 0.29 * 100 is 28.999… in JavaScript.
	const factor = 10 ** decimals;
	const scaled = Number((clamped * factor).toPrecision(12));
	return `$${(Math.floor(scaled) / factor).toFixed(decimals)}`;
}
