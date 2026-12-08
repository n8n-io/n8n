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

export function formatUsd(amount: number): string {
	// A cheap run costs a fraction of a cent, which two decimals would show as $0.00.
	const decimals = amount > 0 && amount < 0.01 ? 3 : 2;
	return `$${Math.max(amount, 0).toFixed(decimals)}`;
}
