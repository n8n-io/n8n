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

	it('should round negative exponential-notation numbers to zero', () => {
		const result = smartDecimal(-0.0000001);
		// `Number((-0.0000001).toFixed(2))` yields `-0`. `toBe(0)` uses `Object.is`
		// and would fail on `-0`, so assert value equality with `===`, which treats
		// `-0 === 0` as `true` — the -0 pitfall.
		expect(result === 0).toBe(true);
	});

	it('should round exponential-notation numbers with a decimal point in the mantissa', () => {
		expect(smartDecimal(1.5e-7, 4)).toBe(0);
		expect(smartDecimal(1.234e-7, 9)).toBe(1.23e-7);
		expect(smartDecimal(1.5e-7, 10)).toBe(1.5e-7);

		const negativeResult = smartDecimal(-1.5e-7, 4);
		expect(negativeResult === 0).toBe(true);
	});
});
