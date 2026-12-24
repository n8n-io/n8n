import { toGaugeValue } from '../prometheus';

describe('toGaugeValue', () => {
	it('returns NaN for an unavailable value', () => {
		const select = vi.fn();

		expect(toGaugeValue<number>(undefined, select)).toBeNaN();
		expect(select).not.toHaveBeenCalled();
	});

	it('returns the selected number for an available value', () => {
		expect(toGaugeValue({ pending: 3 }, (snapshot) => snapshot.pending)).toBe(3);
	});
});
