import { formatUsd, getBalanceLevel } from './balance';

describe('getBalanceLevel', () => {
	it.each([
		{ balance: undefined, level: undefined },
		{ balance: 10, level: 'ok' },
		{ balance: 0.5, level: 'ok' },
		{ balance: 0.49, level: 'low' },
		{ balance: 0.001, level: 'low' },
		{ balance: 0, level: 'empty' },
		{ balance: -1, level: 'empty' },
	])('is $level for $balance', ({ balance, level }) => {
		expect(getBalanceLevel(balance)).toBe(level);
	});
});

describe('formatUsd', () => {
	it.each([
		{ amount: 1.5, text: '$1.50' },
		{ amount: 0.499, text: '$0.49' },
		{ amount: 0.49999999999, text: '$0.49' },
		{ amount: 0.29, text: '$0.29' },
		{ amount: 0.0096, text: '$0.009' },
		{ amount: 0.0042, text: '$0.004' },
		{ amount: 0.0004, text: '<$0.001' },
		{ amount: 0, text: '$0.00' },
		{ amount: -0.2, text: '$0.00' },
		{ amount: undefined, text: '$0.00' },
	])('formats $amount as $text', ({ amount, text }) => {
		expect(formatUsd(amount)).toBe(text);
	});
});
