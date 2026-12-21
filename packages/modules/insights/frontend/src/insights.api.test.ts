import { getLocalTimeZone } from '@internationalized/date';
import type { ListInsightsWorkflowQueryDto, InsightsDateFilterDto } from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { expect } from 'vitest';

import {
	fetchInsightsSummary,
	fetchInsightsByTime,
	fetchInsightsTimeSaved,
	fetchInsightsByWorkflow,
	serializeInsightsFilter,
} from './insights.api';

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
}));

describe('insights.api', () => {
	const mockContext = { baseUrl: '/rest', pushRef: 'test-push-ref' };
	const timeZone = getLocalTimeZone();

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('serializeInsightsFilter', () => {
		it('should return undefined when filter is undefined', () => {
			const result = serializeInsightsFilter(undefined);
			expect(result).toBeUndefined();
		});

		it('should serialize filter with Date objects to ISO strings', () => {
			const startDate = new Date('2025-01-01T00:00:00.000Z');
			const endDate = new Date('2025-01-31T23:59:59.999Z');

			const filter: InsightsDateFilterDto = {
				startDate,
				endDate,
			};

			const result = serializeInsightsFilter(filter);

			expect(result).toEqual({
				startDate: '2025-01-01T00:00:00.000Z',
				endDate: '2025-01-31T23:59:59.999Z',
				timeZone,
			});
		});

		it('should handle filter with only startDate', () => {
			const startDate = new Date('2025-01-01T00:00:00.000Z');

			const filter: InsightsDateFilterDto = {
				startDate,
			};

			const result = serializeInsightsFilter(filter);

			expect(result).toEqual({
				startDate: '2025-01-01T00:00:00.000Z',
				timeZone,
			});
		});

		it('should handle filter with only endDate', () => {
			const endDate = new Date('2025-01-31T23:59:59.999Z');

			const filter: InsightsDateFilterDto = {
				endDate,
			};

			const result = serializeInsightsFilter(filter);

			expect(result).toEqual({
				endDate: '2025-01-31T23:59:59.999Z',
				timeZone,
			});
		});

		it('should preserve additional filter properties', () => {
			const startDate = new Date('2025-01-01T00:00:00.000Z');
			const endDate = new Date('2025-01-31T23:59:59.999Z');

			const filter: ListInsightsWorkflowQueryDto = {
				startDate,
				endDate,
				take: 10,
				skip: 0,
				sortBy: 'workflowName:asc',
			};

			const result = serializeInsightsFilter(filter);

			expect(result).toEqual({
				startDate: '2025-01-01T00:00:00.000Z',
				endDate: '2025-01-31T23:59:59.999Z',
				take: 10,
				skip: 0,
				sortBy: 'workflowName:asc',
				timeZone,
			});
		});

		it('should handle empty filter object', () => {
			const filter: InsightsDateFilterDto = {};

			const result = serializeInsightsFilter(filter);

			expect(result).toEqual({ timeZone });
		});

		it('should include the local timeZone in the serialized output', () => {
			const filter: InsightsDateFilterDto = {
				startDate: new Date('2025-01-01T00:00:00.000Z'),
			};

			const result = serializeInsightsFilter(filter);

			expect(result?.timeZone).toBe(getLocalTimeZone());
		});
	});

	const filter = {
		startDate: new Date('2025-01-01T00:00:00.000Z'),
		endDate: new Date('2025-01-31T23:59:59.999Z'),
		projectId: 'project-1',
	};
	const query = {
		startDate: '2025-01-01T00:00:00.000Z',
		endDate: '2025-01-31T23:59:59.999Z',
		projectId: 'project-1',
		timeZone,
	};
	const series = [
		{
			date: '2025-01-15T00:00:00.000Z',
			values: {
				total: 20,
				succeeded: 18,
				failed: 2,
				failureRate: 0.1,
				averageRunTime: 4000,
				timeSaved: 60,
			},
		},
	];
	const totals = {
		total: { value: 50, deviation: null },
		succeeded: { value: 40, deviation: null },
		failed: { value: 10, deviation: 2 },
		failureRate: { value: 0.2, deviation: -0.03 },
		timeSaved: { value: 60, deviation: 15 },
		averageRunTime: { value: 3000, deviation: 100 },
	};

	it('asks only for the totals of the range for the summary', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue({ totals, series: [] });

		await expect(fetchInsightsSummary(mockContext, filter)).resolves.toEqual(totals);
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			mockContext,
			'GET',
			'/insights/sources/workflows',
			{ ...query, part: 'totals' },
		);
	});

	it('sends no range for the weekly summary, so the server selects the last 7 days', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue({ totals, series: [] });

		await fetchInsightsSummary(mockContext);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			mockContext,
			'GET',
			'/insights/sources/workflows',
			{ part: 'totals' },
		);
	});

	it('asks only for the series of the range for the charts', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue({ totals: {}, series });

		await expect(fetchInsightsByTime(mockContext, filter)).resolves.toEqual(series);
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			mockContext,
			'GET',
			'/insights/sources/workflows',
			{ ...query, part: 'series' },
		);
	});

	it('asks only for the time saved when the user does not have the dashboard', async () => {
		const timeSaved = [{ date: '2025-01-15T00:00:00.000Z', values: { timeSaved: 120 } }];
		vi.mocked(makeRestApiRequest).mockResolvedValue({ totals: {}, series: timeSaved });

		await expect(fetchInsightsTimeSaved(mockContext, filter)).resolves.toEqual(timeSaved);
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			mockContext,
			'GET',
			'/insights/sources/workflows',
			{ ...query, part: 'series', metrics: 'timeSaved' },
		);
	});

	it('returns the rows of the workflow breakdown in the shape of the table', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue({
			count: 26,
			data: [
				{
					id: null,
					attributes: {
						workflowName: 'Deleted workflow',
						hasReadAccess: false,
						projectId: 'project-1',
						projectName: 'Support',
					},
					values: series[0].values,
				},
			],
		});

		const page = { skip: 25, take: 25, sortBy: 'failed:desc' as const };
		await expect(fetchInsightsByWorkflow(mockContext, { ...filter, ...page })).resolves.toEqual({
			count: 26,
			data: [
				{
					workflowId: null,
					workflowName: 'Deleted workflow',
					hasReadAccess: false,
					projectId: 'project-1',
					projectName: 'Support',
					total: 20,
					succeeded: 18,
					failed: 2,
					failureRate: 0.1,
					averageRunTime: 4000,
					timeSaved: 60,
				},
			],
		});
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			mockContext,
			'GET',
			'/insights/sources/workflows/breakdowns/workflow',
			{ ...query, ...page },
		);
	});
});
