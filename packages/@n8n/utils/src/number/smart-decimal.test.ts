import { smartDecimal } from './smart-decimal';

describe('smartDecimal', () => {
	it('should return the same value if it is an integer', () => {
		expect(smartDecimal(42)).toBe(42);
	});

	it('should return the same value if it has only one decimal place', () => {
		expect(smartDecimal(42.5)).toBe(42.5);
	});

	it('should round to two decimal places by default', () => {
		expect(smartDecimal(42.567)).toBe(42.57);
	});

	it('should round to the specified number of decimal places', () => {
		expect(smartDecimal(42.567, 1)).toBe(42.6);
	});

	it('should handle negative numbers correctly', () => {
		expect(smartDecimal(-42.567, 2)).toBe(-42.57);
	});

	it('should handle zero correctly', () => {
		expect(smartDecimal(0)).toBe(0);
	});

	it('should handle very small numbers correctly', () => {
		expect(smartDecimal(0.000567, 5)).toBe(0.00057);
	});

	it('should round to two decimal if it is smaller than the given one', () => {
		expect(smartDecimal(42.56, 3)).toBe(42.56);
	});

	it('should round exponential-notation numbers to zero at the default decimals', () => {
		// `0.0000001` stringifies to `"1e-7"` (no decimal point)
		expect(smartDecimal(0.0000001)).toBe(0);
	});

	it('should round exponential-notation numbers correctly at higher precision', () => {
		expect(smartDecimal(0.0000001, 8)).toBe(0.0000001);
	});

	it.each([
		{ value: 1.5e-7, decimals: 4, expected: 0 },
		{ value: 1.234e-7, decimals: 9, expected: 1.23e-7 },
		{ value: 2.5e-7, decimals: 7, expected: 2e-7 },
	])(
		'should round $value to $decimals decimal places when the mantissa has a decimal point',
		({ value, decimals, expected }) => {
			expect(smartDecimal(value, decimals)).toBe(expected);
		},
	);

	it('should round negative exponential-notation numbers to zero', () => {
		const result = smartDecimal(-0.0000001);
		// `Number((-0.0000001).toFixed(2))` yields `-0`. `toBe(0)` uses `Object.is`
		// and would fail on `-0`, so assert value equality with `===`, which treats
		// `-0 === 0` as `true` — the -0 pitfall.
		expect(result === 0).toBe(true);
	});
});
