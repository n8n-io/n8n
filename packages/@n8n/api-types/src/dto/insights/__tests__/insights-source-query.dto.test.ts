import {
	InsightsSourceBreakdownQueryDto,
	InsightsSourceQueryDto,
} from '../insights-source-query.dto';

const range = { startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-30T23:59:59.999Z' };

describe('InsightsSourceQueryDto', () => {
	it('reads the range and the time zone from the query string', () => {
		const result = InsightsSourceQueryDto.safeParse({ ...range, timeZone: 'Europe/Berlin' });

		expect(result.data).toEqual({
			startDate: new Date('2026-11-01T00:00:00.000Z'),
			endDate: new Date('2026-11-30T23:59:59.999Z'),
			timeZone: 'Europe/Berlin',
		});
	});

	it('refuses an invalid date', () => {
		expect(InsightsSourceQueryDto.safeParse({ ...range, startDate: 'yesterday' }).success).toBe(
			false,
		);
	});

	it('accepts a query without a range, and splits the metrics', () => {
		const result = InsightsSourceQueryDto.safeParse({
			part: 'series',
			metrics: 'timeSaved,total',
		});

		expect(result.data).toEqual({ part: 'series', metrics: ['timeSaved', 'total'] });
	});

	it('refuses an unknown part', () => {
		expect(InsightsSourceQueryDto.safeParse({ ...range, part: 'all' }).success).toBe(false);
	});

	it.each([
		['an unknown time zone', 'Mars/Olympus'],
		['an offset', '+05'],
		['a negative offset', '-03:00'],
	])('drops %s, so the buckets fall back to UTC', (_, timeZone) => {
		const result = InsightsSourceQueryDto.safeParse({ ...range, timeZone });

		expect(result.success).toBe(true);
		expect(result.data?.timeZone).toBeUndefined();
	});
});

describe('InsightsSourceBreakdownQueryDto', () => {
	it('reads the page and the sort, and limits a page to 100 rows', () => {
		const result = InsightsSourceBreakdownQueryDto.safeParse({
			...range,
			skip: '20',
			take: '500',
			sortBy: 'tokens:desc',
		});

		expect(result.data).toMatchObject({ skip: 20, take: 100, sortBy: 'tokens:desc' });
	});
});
