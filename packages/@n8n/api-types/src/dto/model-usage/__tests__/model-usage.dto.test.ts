import { ModelUsageCallsQueryDto, ModelUsageRangeQueryDto } from '../model-usage.dto';

const range = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-17T00:00:00+02:00' };

describe('ModelUsageRangeQueryDto', () => {
	test('accepts a range of ISO date-times, with or without an offset', () => {
		expect(ModelUsageRangeQueryDto.safeParse(range).success).toBe(true);
	});

	test.each([
		['without a start', { to: range.to }],
		['without an end', { from: range.from }],
		['with a date only', { ...range, from: '2026-12-01' }],
		['with text that is no date', { ...range, to: 'yesterday' }],
		['with an impossible offset', { ...range, to: '2026-12-17T00:00:00+25:00' }],
	])('rejects a range %s', (_name, query) => {
		expect(ModelUsageRangeQueryDto.safeParse(query).success).toBe(false);
	});
});

describe('ModelUsageCallsQueryDto', () => {
	test('gives the newest calls first, 25 at a time, by default', () => {
		expect(ModelUsageCallsQueryDto.parse(range)).toEqual({
			...range,
			skip: 0,
			take: 25,
			sortBy: 'finishedAt',
			sortOrder: 'desc',
		});
	});

	test('reads paging and sorting from query strings, with at most 100 calls a page', () => {
		expect(
			ModelUsageCallsQueryDto.parse({
				...range,
				skip: '50',
				take: '500',
				sortBy: 'estimatedCostUsd',
				sortOrder: 'asc',
			}),
		).toMatchObject({ skip: 50, take: 100, sortBy: 'estimatedCostUsd', sortOrder: 'asc' });
	});

	test('rejects a page of 0 calls, which would read every call of the range', () => {
		expect(ModelUsageCallsQueryDto.safeParse({ ...range, take: '0' }).success).toBe(false);
	});

	test('rejects a sort key that is not offered', () => {
		expect(ModelUsageCallsQueryDto.safeParse({ ...range, sortBy: 'userEmail' }).success).toBe(
			false,
		);
	});
});
