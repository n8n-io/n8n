import { formatResourceListDate } from './resourceListColumns';

describe('formatResourceListDate', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2025-06-15T12:00:00.000Z'), toFake: ['Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('leaves out the year for a date in the current year, whatever the input type', () => {
		const date = '2025-03-05T10:00:00.000Z';

		expect(formatResourceListDate(date)).toBe('5 March');
		expect(formatResourceListDate(new Date(date))).toBe('5 March');
		expect(formatResourceListDate(new Date(date).getTime())).toBe('5 March');
	});

	it('shows the year for a date in another year', () => {
		const date = new Date('2024-03-05T10:00:00.000Z');

		expect(formatResourceListDate(date)).toBe('5 March, 2024');
		expect(formatResourceListDate(date.getTime())).toBe('5 March, 2024');
	});
});
